package db

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/monvit/volta/server/internal/config"
	"github.com/monvit/volta/server/internal/logger"
	pbt "github.com/monvit/volta/server/pb/types"
)

const (
	defaultMaxRows       = 5000
	defaultFlushInterval = time.Second
	ingestQueueSize      = 1024
	maxQueryLimit        = 100000
	MaxPerSeriesLimit    = 500
)

type Point struct {
	TS         time.Time `json:"ts"`
	AgentID    string    `json:"agent_id"`
	MetricType int16     `json:"metric_type"`
	DeviceID   *string   `json:"device_id,omitempty"`
	Value      float64   `json:"value"`
}

func (p Point) vals() []any {
	deviceID := ""
	if p.DeviceID != nil {
		deviceID = *p.DeviceID
	}
	return []any{p.TS, p.AgentID, p.MetricType, deviceID, p.Value}
}

type Store struct {
	pool          *pgxpool.Pool
	retentionDays int

	writeCh chan []Point
	wg      sync.WaitGroup
	ctx     context.Context
	cancel  context.CancelFunc
	done    chan struct{}

	maxRows       int
	flushInterval time.Duration
}

func Open(ctx context.Context, cfg config.DBConfig) (*Store, error) {
	if cfg.DSN == "" {
		return nil, fmt.Errorf("db: dsn is empty")
	}

	poolCfg, err := pgxpool.ParseConfig(cfg.DSN)
	if err != nil {
		return nil, fmt.Errorf("db: parse dsn: %w", err)
	}

	maxConns := int32(cfg.MaxConns)
	if maxConns < 1 {
		maxConns = 8
	}
	minConns := int32(cfg.MaxIdle)
	if minConns < 0 || minConns > maxConns {
		minConns = 0
	}
	poolCfg.MaxConns = maxConns
	poolCfg.MinConns = minConns

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, fmt.Errorf("db: create pool: %w", err)
	}

	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("db: ping: %w", err)
	}

	storeCtx, cancel := context.WithCancel(context.Background())
	s := &Store{
		pool:          pool,
		retentionDays: cfg.Retention,
		writeCh:       make(chan []Point, ingestQueueSize),
		ctx:           storeCtx,
		cancel:        cancel,
		done:          make(chan struct{}),
		maxRows:       defaultMaxRows,
		flushInterval: defaultFlushInterval,
	}

	if err := s.applyRetention(storeCtx); err != nil {
		cancel()
		pool.Close()
		return nil, fmt.Errorf("db: apply retention policy: %w", err)
	}

	s.wg.Add(1)
	go s.runWriter()

	return s, nil
}

func (s *Store) Close() {
	select {
	case <-s.done:
		return
	default:
	}

	s.cancel()
	s.wg.Wait()
	s.pool.Close()
	close(s.done)
}

func (s *Store) Ingest(agentID string, batch *pbt.MetricBatch) {
	select {
	case <-s.done:
		return
	default:
	}

	if _, err := uuid.Parse(agentID); err != nil {
		logger.Warn("db: dropping batch with invalid agent id %q", agentID)
		return
	}

	points := pointsFromBatch(agentID, batch)
	if len(points) == 0 {
		return
	}

	select {
	case s.writeCh <- points:
	default:
		logger.Warn("db: ingest queue full, dropping batch from agent %s", agentID)
	}
}

func pointsFromBatch(agentID string, batch *pbt.MetricBatch) []Point {
	header := batch.GetHeader()
	if header == nil {
		return nil
	}

	sts := batch.TimestampsNs
	if len(sts) > len(batch.Values) {
		sts = sts[:len(batch.Values)]
	}
	if len(sts) == 0 {
		return nil
	}

	mt := int16(header.GetMetricType())
	deviceID := deviceIDString(header.GetDeviceId())

	points := make([]Point, 0, len(sts))
	for i, ns := range sts {
		points = append(points, Point{
			TS:         time.Unix(0, int64(ns)),
			AgentID:    agentID,
			MetricType: mt,
			DeviceID:   deviceID,
			Value:      batch.Values[i],
		})
	}

	return points
}

func deviceIDString(d *pbt.DeviceID) *string {
	if d == nil {
		return nil
	}

	var v string
	switch id := d.GetDevice().(type) {
	case *pbt.DeviceID_Gpu:
		g := id.Gpu
		v = fmt.Sprintf("gpu:%04x:%02x:%02x.%x", g.PciDomain, g.PciBus, g.PciDevice, g.PciFunction)
	case *pbt.DeviceID_Cpu:
		c := id.Cpu
		if c.CoreIndex > 0 {
			v = fmt.Sprintf("cpu:s%d-c%d", c.SocketIndex, c.CoreIndex)
		} else {
			v = fmt.Sprintf("cpu:s%d", c.SocketIndex)
		}
	case *pbt.DeviceID_Network:
		v = fmt.Sprintf("net:ifindex%d", id.Network.Ifindex)
	case *pbt.DeviceID_Disk:
		v = fmt.Sprintf("disk:%d:%d", id.Disk.Major, id.Disk.Minor)
	default:
		return nil
	}

	return &v
}

func (s *Store) runWriter() {
	defer s.wg.Done()

	ticker := time.NewTicker(s.flushInterval)
	defer ticker.Stop()

	var buf []Point
	flush := func() {
		if len(buf) == 0 {
			return
		}
		if err := copyPoints(s.ctx, s.pool, buf); err != nil {
			logger.Error("db: ingest failed, dropping %d rows: %v", len(buf), err)
		}
		buf = buf[:0]
	}

	for {
		select {
		case <-s.ctx.Done():
			flush()
			return
		case batch, ok := <-s.writeCh:
			if !ok {
				flush()
				return
			}
			buf = append(buf, batch...)
			if len(buf) >= s.maxRows {
				flush()
			}
		case <-ticker.C:
			flush()
		}
	}
}

func copyPoints(ctx context.Context, pool *pgxpool.Pool, points []Point) error {
	_, err := pool.CopyFrom(
		ctx,
		pgx.Identifier{"metrics"},
		[]string{"ts", "agent_id", "metric_type", "device_id", "value"},
		pgx.CopyFromSlice(len(points), func(i int) ([]any, error) {
			return points[i].vals(), nil
		}),
	)
	return err
}

func (s *Store) applyRetention(ctx context.Context) error {
	if s.retentionDays < 1 {
		s.retentionDays = 30
	}

	if _, err := s.pool.Exec(ctx, `SELECT remove_retention_policy('metrics', if_exists => TRUE)`); err != nil {
		return err
	}

	_, err := s.pool.Exec(
		ctx,
		`SELECT add_retention_policy('metrics', make_interval(days => $1), if_not_exists => TRUE)`,
		s.retentionDays,
	)
	return err
}

type SeriesFilter struct {
	MetricType int16
	DeviceID   string
}

type SeriesKey struct {
	MetricType int16   `json:"metric_type"`
	DeviceID   *string `json:"device_id,omitempty"`
}

type QueryOptions struct {
	AgentID        string
	MetricType     *int16
	MetricTypes    []int16
	DeviceID       *string
	Series         []SeriesFilter
	From           time.Time
	To             time.Time
	Limit          int
	Newest         bool
	PerSeriesLimit int
}

var ErrInvalidAgentID = errors.New("db: invalid agent id")

func (s *Store) ListSeries(ctx context.Context, agentID string, from, to time.Time) ([]SeriesKey, error) {
	if _, err := uuid.Parse(agentID); err != nil {
		return nil, fmt.Errorf("%w: %q", ErrInvalidAgentID, agentID)
	}

	rows, err := s.pool.Query(ctx, `
		SELECT DISTINCT metric_type, device_id
		FROM metrics
		WHERE agent_id = $1 AND ts >= $2 AND ts <= $3
		ORDER BY metric_type ASC, device_id ASC`,
		agentID, from, to,
	)
	if err != nil {
		return nil, fmt.Errorf("db: list series: %w", err)
	}
	defer rows.Close()

	out := make([]SeriesKey, 0)
	for rows.Next() {
		var k SeriesKey
		var deviceID string
		if err := rows.Scan(&k.MetricType, &deviceID); err != nil {
			return nil, fmt.Errorf("db: scan series: %w", err)
		}
		if deviceID != "" {
			k.DeviceID = &deviceID
		}
		out = append(out, k)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("db: iterate series: %w", err)
	}

	return out, nil
}

func (s *Store) Query(ctx context.Context, o QueryOptions) ([]Point, error) {
	if _, err := uuid.Parse(o.AgentID); err != nil {
		return nil, fmt.Errorf("%w: %q", ErrInvalidAgentID, o.AgentID)
	}
	if o.Limit <= 0 || o.Limit > maxQueryLimit {
		o.Limit = maxQueryLimit
	}
	if o.PerSeriesLimit > MaxPerSeriesLimit {
		o.PerSeriesLimit = MaxPerSeriesLimit
	}

	q, args := buildMetricsQuery(o)
	rows, err := s.pool.Query(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("db: query metrics: %w", err)
	}
	defer rows.Close()

	out := make([]Point, 0)
	for rows.Next() {
		var p Point
		var deviceID string
		if err := rows.Scan(&p.TS, &p.AgentID, &p.MetricType, &deviceID, &p.Value); err != nil {
			return nil, fmt.Errorf("db: scan metric: %w", err)
		}
		if deviceID != "" {
			p.DeviceID = &deviceID
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("db: iterate metrics: %w", err)
	}
	if o.Newest || o.PerSeriesLimit > 0 {
		slices.Reverse(out)
	}

	return out, nil
}

func buildMetricsQuery(o QueryOptions) (string, []any) {
	if o.PerSeriesLimit > 0 {
		return buildPerSeriesMetricsQuery(o)
	}

	q := `SELECT ts, agent_id, metric_type, device_id, value
		FROM metrics
		WHERE agent_id = $1 AND ts >= $2 AND ts <= $3`
	args := []any{o.AgentID, o.From, o.To}
	q, args = appendMetricFilters(q, args, o)

	order := "ASC"
	if o.Newest {
		order = "DESC"
	}
	q += fmt.Sprintf(" ORDER BY ts %s LIMIT %d", order, o.Limit)
	return q, args
}

// buildPerSeriesMetricsQuery returns the newest PerSeriesLimit raw samples of
// every (metric_type, device_id) series in the window, ordered descending so
// Query can reverse the result into chronological order.
func buildPerSeriesMetricsQuery(o QueryOptions) (string, []any) {
	args := []any{o.AgentID, o.From, o.To}
	seriesFilter, args := appendMetricFilters("", args, o)

	if o.PerSeriesLimit == 1 {
		q := fmt.Sprintf(`SELECT ts, agent_id, metric_type, device_id, value
		FROM (
			SELECT DISTINCT ON (agent_id, metric_type, device_id)
				ts, agent_id, metric_type, device_id, value
			FROM metrics
			WHERE agent_id = $1 AND ts >= $2 AND ts <= $3%s
			ORDER BY agent_id, metric_type, device_id, ts DESC
		) latest
		ORDER BY ts DESC, metric_type DESC, device_id DESC
		LIMIT %d`, seriesFilter, o.Limit)
		return q, args
	}

	args = append(args, o.PerSeriesLimit)
	perSeriesArg := len(args)

	q := fmt.Sprintf(`WITH series AS (
			SELECT DISTINCT metric_type, device_id
			FROM metrics
			WHERE agent_id = $1 AND ts >= $2 AND ts <= $3%s
		)
		SELECT m.ts, m.agent_id, m.metric_type, m.device_id, m.value
		FROM series s
		CROSS JOIN LATERAL (
			SELECT ts, agent_id, metric_type, device_id, value
			FROM metrics
			WHERE agent_id = $1
				AND metric_type = s.metric_type
				AND device_id = s.device_id
				AND ts >= $2 AND ts <= $3
			ORDER BY ts DESC
			LIMIT $%d
		) m
		ORDER BY m.ts DESC, m.metric_type DESC, m.device_id DESC
		LIMIT %d`, seriesFilter, perSeriesArg, o.Limit)
	return q, args
}

func appendMetricFilters(q string, args []any, o QueryOptions) (string, []any) {
	switch {
	case len(o.Series) > 0:
		parts := make([]string, 0, len(o.Series))
		for _, series := range o.Series {
			n := len(args) + 1
			if series.DeviceID == "" || series.DeviceID == "system" {
				parts = append(parts, fmt.Sprintf("(metric_type = $%d AND device_id IN ('', 'system'))", n))
				args = append(args, series.MetricType)
				continue
			}
			parts = append(parts, fmt.Sprintf("(metric_type = $%d AND device_id = $%d)", n, n+1))
			args = append(args, series.MetricType, series.DeviceID)
		}
		q += " AND (" + strings.Join(parts, " OR ") + ")"
	case len(o.MetricTypes) > 0:
		q += fmt.Sprintf(" AND metric_type = ANY($%d::smallint[])", len(args)+1)
		args = append(args, o.MetricTypes)
	case o.MetricType != nil:
		q += fmt.Sprintf(" AND metric_type = $%d", len(args)+1)
		args = append(args, *o.MetricType)
	}

	if len(o.Series) == 0 && o.DeviceID != nil && *o.DeviceID != "" {
		if *o.DeviceID == "system" {
			q += " AND device_id IN ('', 'system')"
		} else {
			q += fmt.Sprintf(" AND device_id = $%d", len(args)+1)
			args = append(args, *o.DeviceID)
		}
	}
	return q, args
}
