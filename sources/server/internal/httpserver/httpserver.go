package httpserver

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/monvit/volta/server/internal/alias"
	"github.com/monvit/volta/server/internal/analysis"
	commandrouter "github.com/monvit/volta/server/internal/commandRouter"
	dbstore "github.com/monvit/volta/server/internal/db"
	"github.com/monvit/volta/server/internal/hub"
	"github.com/monvit/volta/server/internal/logger"
	"github.com/monvit/volta/server/internal/registry"
	"github.com/monvit/volta/server/internal/session"
	pbt "github.com/monvit/volta/server/pb/types"
)

// ── HTTP Server ──────────────────────────────────────────────────────────────

type metricStore interface {
	Query(context.Context, dbstore.QueryOptions) ([]dbstore.Point, error)
	ListSeries(ctx context.Context, agentID string, from, to time.Time) ([]dbstore.SeriesKey, error)
	ListAgents(context.Context) ([]dbstore.AgentRecord, error)
	UpsertAgent(ctx context.Context, id, hostname, agentAlias string, seenAt time.Time) (dbstore.AgentRecord, error)
	GetAgentsByIDs(ctx context.Context, ids []string) (map[string]dbstore.AgentRecord, error)
	SetAgentUserAlias(ctx context.Context, id string, userAlias *string) (dbstore.AgentRecord, error)
}

type HTTPServer struct {
	registry       *registry.AgentRegistry
	router         *commandrouter.CommandRouter
	hub            *hub.WSHub
	store          metricStore
	analyzer       *analysis.Client
	allowedOrigins []string
	mux            *chi.Mux
}

func NewHTTPServer(
	registry *registry.AgentRegistry,
	router *commandrouter.CommandRouter,
	hub *hub.WSHub,
	store *dbstore.Store,
	analyzer *analysis.Client,
	allowedOrigins []string,
) *HTTPServer {
	s := &HTTPServer{
		registry:       registry,
		router:         router,
		hub:            hub,
		analyzer:       analyzer,
		allowedOrigins: allowedOrigins,
	}
	if store != nil {
		s.store = store
	}
	s.mux = s.routes()
	return s
}

func (s *HTTPServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

func (s *HTTPServer) routes() *chi.Mux {
	mux := chi.NewRouter()

	mux.Use(middleware.RequestID)
	mux.Use(middleware.RealIP)
	mux.Use(middleware.Recoverer)
	mux.Use(corsMiddleware(s.allowedOrigins))
	mux.Use(middleware.Timeout(30 * time.Second))

	mux.Route("/api", func(r chi.Router) {
		r.Get("/agents", s.HandleListAgents)
		r.Patch("/agents/{id}", s.HandleUpdateAgent)
		r.Get("/agents/{id}/series", s.HandleAgentSeries)
		r.Get("/agents/{id}/metrics", s.HandleAgentMetrics)
		r.Post("/agents/{id}/analyze", s.HandleAnalyze)
		r.Post("/agents/{id}/report", s.HandleReport)
		r.Post("/agents/{id}/stream", s.HandleStreamData)
		r.Post("/agents/{id}/send", s.HandleSendData)
	})

	mux.Get("/ws", s.hub.HandleWS)

	return mux
}

func corsMiddleware(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, origin := range allowedOrigins {
		allowed[origin] = struct{}{}
	}

	isAllowed := func(origin string) bool {
		if origin == "" {
			return true
		}
		_, ok := allowed[origin]
		return ok
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin == "" {
				next.ServeHTTP(w, r)
				return
			}

			if !isAllowed(origin) {
				if r.Method == http.MethodOptions {
					http.Error(w, "origin not allowed", http.StatusForbidden)
					return
				}
				next.ServeHTTP(w, r)
				return
			}

			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept")

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// ── Handlers ─────────────────────────────────────────────────────────────────

func timestampOrNil(t time.Time) *timestamppb.Timestamp {
	if t.IsZero() {
		return nil
	}
	return timestamppb.New(t.UTC())
}

func toProtoAgent(id, hostname, effectiveAlias string, connected bool, lastSeen time.Time) *pbt.Agent {
	status := pbt.AgentStatus_AGENT_STATUS_DISCONNECTED
	if connected {
		status = pbt.AgentStatus_AGENT_STATUS_CONNECTED
	}
	return &pbt.Agent{
		Id:       id,
		Status:   status,
		Hostname: hostname,
		Alias:    effectiveAlias,
		LastSeen: timestampOrNil(lastSeen),
	}
}

func compareAgents(a, b *pbt.Agent) int {
	aOnline := a.Status == pbt.AgentStatus_AGENT_STATUS_CONNECTED
	bOnline := b.Status == pbt.AgentStatus_AGENT_STATUS_CONNECTED
	if aOnline != bOnline {
		if aOnline {
			return -1
		}
		return 1
	}
	switch {
	case a.LastSeen != nil && b.LastSeen != nil:
		if c := b.LastSeen.AsTime().Compare(a.LastSeen.AsTime()); c != 0 {
			return c
		}
	case a.LastSeen != nil:
		return -1
	case b.LastSeen != nil:
		return 1
	}
	return cmp.Compare(a.Id, b.Id)
}

// GET /api/agents
func (s *HTTPServer) HandleListAgents(w http.ResponseWriter, r *http.Request) {
	var records []dbstore.AgentRecord
	if s.store != nil {
		var err error
		records, err = s.store.ListAgents(r.Context())
		if err != nil {
			logger.Error("db list agents failed, falling back to live sessions: %v", err)
		}
	}

	var live map[string]*session.AgentSession
	if s.registry != nil {
		sessions := s.registry.List()
		live = make(map[string]*session.AgentSession, len(sessions))
		for _, sess := range sessions {
			live[sess.ID] = sess
		}
	}

	agents := make([]*pbt.Agent, 0, len(records)+len(live))
	for _, rec := range records {
		_, online := live[rec.ID]
		delete(live, rec.ID)
		agents = append(agents, toProtoAgent(rec.ID, rec.Hostname, rec.EffectiveAlias(), online, rec.LastSeen))
	}
	for _, sess := range live {
		agents = append(agents, toProtoAgent(sess.ID, sess.Hostname, sess.AgentAlias, true, time.Time{}))
	}

	slices.SortFunc(agents, compareAgents)
	writeJSON(w, http.StatusOK, &pbt.ListAgentsResponse{Agents: agents})
}

// PATCH /api/agents/{id}
func (s *HTTPServer) HandleUpdateAgent(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		http.Error(w, "database is disabled", http.StatusServiceUnavailable)
		return
	}

	agentID := chi.URLParam(r, "id")
	if agentID == "" {
		http.Error(w, "missing agent id", http.StatusBadRequest)
		return
	}

	// Decode into a raw map so omitted "alias" (400) is distinct from explicit "alias": null (clear).
	defer r.Body.Close()
	var body map[string]json.RawMessage
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	rawAlias, ok := body["alias"]
	if !ok {
		http.Error(w, "missing alias field", http.StatusBadRequest)
		return
	}

	var aliasVal *string
	if err := json.Unmarshal(rawAlias, &aliasVal); err != nil {
		http.Error(w, "alias must be a string or null", http.StatusBadRequest)
		return
	}

	var userAlias *string
	if aliasVal != nil {
		normalized, err := alias.Normalize(*aliasVal)
		if err != nil {
			http.Error(w, fmt.Sprintf("invalid alias: at most %d printable ASCII characters", alias.MaxAliasLength), http.StatusBadRequest)
			return
		}
		if normalized != "" {
			userAlias = &normalized
		}
	}

	var live *session.AgentSession
	if s.registry != nil {
		live = s.registry.Get(agentID)
	}

	rec, err := s.store.SetAgentUserAlias(r.Context(), agentID, userAlias)
	if errors.Is(err, dbstore.ErrAgentNotFound) && live != nil {
		// Recover if the agent connected during a transient DB outage.
		if _, upsertErr := s.store.UpsertAgent(r.Context(), agentID, live.Hostname, live.AgentAlias, time.Now().UTC()); upsertErr != nil {
			err = upsertErr
		} else {
			rec, err = s.store.SetAgentUserAlias(r.Context(), agentID, userAlias)
		}
	}
	if errors.Is(err, dbstore.ErrAgentNotFound) {
		http.Error(w, "agent not found", http.StatusNotFound)
		return
	}
	if err != nil {
		logger.Error("set agent alias failed: %v", err)
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}

	connected := s.registry != nil && s.registry.Get(agentID) != nil
	writeJSON(w, http.StatusOK, toProtoAgent(rec.ID, rec.Hostname, rec.EffectiveAlias(), connected, rec.LastSeen))
}

// GET /api/agents/{id}/series
func (s *HTTPServer) HandleAgentSeries(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		http.Error(w, "database is disabled", http.StatusServiceUnavailable)
		return
	}

	agentID := chi.URLParam(r, "id")
	if _, err := uuid.Parse(agentID); err != nil {
		http.Error(w, "invalid agent id", http.StatusBadRequest)
		return
	}

	from, to, err := parseTimeRange(r)
	if err != nil {
		http.Error(w, "invalid from/to timestamps", http.StatusBadRequest)
		return
	}
	if from.After(to) {
		http.Error(w, "from must be before or equal to to", http.StatusBadRequest)
		return
	}

	series, err := s.store.ListSeries(r.Context(), agentID, from, to)
	if errors.Is(err, dbstore.ErrInvalidAgentID) {
		http.Error(w, "invalid agent id", http.StatusBadRequest)
		return
	}
	if err != nil {
		logger.Error("db list series failed: %v", err)
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}
	if series == nil {
		series = []dbstore.SeriesKey{}
	}

	writeJSON(w, http.StatusOK, map[string]any{"series": series})
}

// GET /api/agents/{id}/metrics
func (s *HTTPServer) HandleAgentMetrics(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		http.Error(w, "database is disabled", http.StatusServiceUnavailable)
		return
	}

	agentID := chi.URLParam(r, "id")
	if _, err := uuid.Parse(agentID); err != nil {
		http.Error(w, "invalid agent id", http.StatusBadRequest)
		return
	}

	from, to, err := parseTimeRange(r)
	if err != nil {
		http.Error(w, "invalid from/to timestamps", http.StatusBadRequest)
		return
	}
	if from.After(to) {
		http.Error(w, "from must be before or equal to to", http.StatusBadRequest)
		return
	}

	var metricType *int16
	if raw := r.URL.Query().Get("metric_type"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 0 || v > math.MaxInt16 {
			http.Error(w, "invalid metric_type", http.StatusBadRequest)
			return
		}
		mt := int16(v)
		metricType = &mt
	}

	deviceID := optionalTrimmed(r.URL.Query().Get("device_id"))

	perSeriesLimit := 0
	if raw := r.URL.Query().Get("per_series_limit"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 || v > dbstore.MaxPerSeriesLimit {
			http.Error(w, "invalid per_series_limit", http.StatusBadRequest)
			return
		}
		perSeriesLimit = v
	}

	limit := 1000
	if perSeriesLimit > 0 {
		// The per-series clause is the real cap. Leave the outer LIMIT at the
		// store maximum so one chatty series cannot push the others out.
		limit = 0
	}
	if raw := r.URL.Query().Get("limit"); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v <= 0 {
			http.Error(w, "invalid limit", http.StatusBadRequest)
			return
		}
		limit = v
	}

	newest := perSeriesLimit > 0
	if raw := r.URL.Query().Get("newest"); raw != "" {
		v, err := strconv.ParseBool(raw)
		if err != nil {
			http.Error(w, "invalid newest", http.StatusBadRequest)
			return
		}
		if perSeriesLimit > 0 && !v {
			http.Error(w, "per_series_limit requires newest=true", http.StatusBadRequest)
			return
		}
		newest = v
	}

	points, err := s.store.Query(r.Context(), dbstore.QueryOptions{
		AgentID:        agentID,
		MetricType:     metricType,
		DeviceID:       deviceID,
		From:           from,
		To:             to,
		Limit:          limit,
		Newest:         newest,
		PerSeriesLimit: perSeriesLimit,
	})
	if errors.Is(err, dbstore.ErrInvalidAgentID) {
		http.Error(w, "invalid agent id", http.StatusBadRequest)
		return
	}
	if err != nil {
		logger.Error("db query failed: %v", err)
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}
	if points == nil {
		points = []dbstore.Point{}
	}

	writeJSON(w, http.StatusOK, map[string]any{"points": points})
}

type analyzeRequest struct {
	From            string                             `json:"from"`
	To              string                             `json:"to"`
	MetricTypes     []int16                            `json:"metric_types"`
	DeviceID        string                             `json:"device_id"`
	BucketSeconds   int                                `json:"bucket_seconds"`
	Sigma           float64                            `json:"sigma"`
	MinPoints       int                                `json:"min_points"`
	SMAPeriod       int                                `json:"sma_period"`
	EMAPeriod       int                                `json:"ema_period"`
	Pairs           [][2]string                        `json:"pairs"`
	BaselineKey     string                             `json:"baseline_key"`
	EDSK            *float64                           `json:"eds_k"`
	EnergyBaselines map[string]analysis.EnergyBaseline `json:"energy_baselines"`
}

// POST /api/agents/{id}/analyze
func (s *HTTPServer) HandleAnalyze(w http.ResponseWriter, r *http.Request) {
	s.handleAnalysis(w, r, false)
}

func (s *HTTPServer) HandleReport(w http.ResponseWriter, r *http.Request) {
	s.handleAnalysis(w, r, true)
}

func (s *HTTPServer) handleAnalysis(w http.ResponseWriter, r *http.Request, report bool) {
	if s.store == nil {
		http.Error(w, "database is disabled", http.StatusServiceUnavailable)
		return
	}
	if !s.analyzer.Enabled() {
		http.Error(w, "analysis is disabled", http.StatusServiceUnavailable)
		return
	}

	agentID := chi.URLParam(r, "id")
	if _, err := uuid.Parse(agentID); err != nil {
		http.Error(w, "invalid agent id", http.StatusBadRequest)
		return
	}

	defer r.Body.Close()
	payload := analyzeRequest{BucketSeconds: 60, Sigma: 3, MinPoints: 8, SMAPeriod: analysis.DefaultPeriod, EMAPeriod: analysis.DefaultPeriod}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&payload); err != nil {
		if !errors.Is(err, io.EOF) {
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
	}

	fromValues := r.URL.Query()["from"]
	if payload.From != "" {
		fromValues = []string{payload.From}
	}
	toValues := r.URL.Query()["to"]
	if payload.To != "" {
		toValues = []string{payload.To}
	}
	from, to, err := parseTimeRangeValues(fromValues, toValues)
	if err != nil {
		http.Error(w, "invalid from/to timestamps", http.StatusBadRequest)
		return
	}
	if !from.Before(to) {
		http.Error(w, "from must be before to", http.StatusBadRequest)
		return
	}
	if payload.BucketSeconds < 1 || payload.Sigma <= 0 || payload.MinPoints < 2 || payload.SMAPeriod < 1 || payload.EMAPeriod < 1 {
		http.Error(w, "invalid analysis options", http.StatusBadRequest)
		return
	}
	if payload.EDSK != nil {
		k := *payload.EDSK
		if math.IsNaN(k) || math.IsInf(k, 0) || k <= 1 {
			http.Error(w, "invalid analysis options (eds_k must be > 1)", http.StatusBadRequest)
			return
		}
	}
	if len(payload.EnergyBaselines) > 64 {
		http.Error(w, "too many energy baselines", http.StatusBadRequest)
		return
	}
	for key, baseline := range payload.EnergyBaselines {
		if _, _, ok := parseSeriesKey(key); !ok ||
			math.IsNaN(baseline.EnergyJ) || math.IsInf(baseline.EnergyJ, 0) || baseline.EnergyJ <= 0 ||
			math.IsNaN(baseline.DurationSec) || math.IsInf(baseline.DurationSec, 0) || baseline.DurationSec <= 0 {
			http.Error(w, "invalid energy_baselines", http.StatusBadRequest)
			return
		}
	}
	if len(payload.MetricTypes) > 64 || len(payload.Pairs) > 32 {
		http.Error(w, "too many metric types or pairs", http.StatusBadRequest)
		return
	}

	allowed := make(map[int16]struct{}, len(payload.MetricTypes))
	for _, metricType := range payload.MetricTypes {
		name, ok := pbt.MetricType_name[int32(metricType)]
		if !ok || name == "METRIC_TYPE_UNSPECIFIED" {
			http.Error(w, "invalid metric_type", http.StatusBadRequest)
			return
		}
		allowed[metricType] = struct{}{}
	}
	series, err := analysisSeries(payload.Pairs)
	if err != nil {
		http.Error(w, "invalid pair", http.StatusBadRequest)
		return
	}
	if payload.BaselineKey != "" {
		metricType, deviceID, ok := parseSeriesKey(payload.BaselineKey)
		if !ok {
			http.Error(w, "invalid baseline_key", http.StatusBadRequest)
			return
		}
		baseline := dbstore.SeriesFilter{MetricType: metricType, DeviceID: deviceID}
		found := false
		for _, existing := range series {
			if existing == baseline {
				found = true
				break
			}
		}
		if !found {
			series = append(series, baseline)
		}
	}

	filterDeviceID := optionalTrimmed(payload.DeviceID)

	limit := s.analyzer.MaxRows()
	points, err := s.store.Query(r.Context(), dbstore.QueryOptions{
		AgentID:     agentID,
		MetricTypes: payload.MetricTypes,
		DeviceID:    filterDeviceID,
		Series:      series,
		From:        from,
		To:          to,
		Limit:       limit,
		Newest:      true,
	})
	if err != nil {
		logger.Error("db query failed: %v", err)
		http.Error(w, "internal server error", http.StatusInternalServerError)
		return
	}

	rows := make([]analysis.Point, 0, len(points))
	for _, point := range points {
		if len(allowed) > 0 {
			if _, ok := allowed[point.MetricType]; !ok {
				continue
			}
		}
		name, ok := pbt.MetricType_name[int32(point.MetricType)]
		if !ok || name == "METRIC_TYPE_UNSPECIFIED" {
			continue
		}
		deviceID := "system"
		if point.DeviceID != nil && *point.DeviceID != "" {
			deviceID = *point.DeviceID
		}
		if filterDeviceID != nil && len(series) == 0 && deviceID != *filterDeviceID {
			continue
		}
		rows = append(rows, analysis.Point{
			MetricType:  name,
			DeviceID:    deviceID,
			TimestampNS: point.TS.UnixNano(),
			Value:       point.Value,
		})
	}

	var notices []string
	if len(points) >= limit {
		notices = []string{fmt.Sprintf("truncated to the newest %d samples", limit)}
	}

	req := analysis.Request{
		Source:  "database",
		Points:  rows,
		Notices: notices,
		Options: analysis.Options{
			BucketSeconds:   payload.BucketSeconds,
			Sigma:           payload.Sigma,
			MinPoints:       payload.MinPoints,
			SMAPeriod:       payload.SMAPeriod,
			EMAPeriod:       payload.EMAPeriod,
			Pairs:           payload.Pairs,
			BaselineKey:     payload.BaselineKey,
			EDSK:            payload.EDSK,
			EnergyBaselines: payload.EnergyBaselines,
		},
	}
	var result []byte
	if report {
		result, err = s.analyzer.Report(r.Context(), req)
	} else {
		result, err = s.analyzer.Analyze(r.Context(), req)
	}
	switch {
	case errors.Is(err, analysis.ErrInvalidRequest):
		http.Error(w, err.Error(), http.StatusBadRequest)
	case errors.Is(err, analysis.ErrDisabled):
		http.Error(w, "analysis is disabled", http.StatusServiceUnavailable)
	case errors.Is(err, analysis.ErrUnavailable):
		logger.Error("analysis service unavailable: %v", err)
		http.Error(w, "analysis service unavailable", http.StatusBadGateway)
	case err != nil:
		logger.Error("analysis failed: %v", err)
		http.Error(w, "internal server error", http.StatusInternalServerError)
	case report:
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Disposition", `attachment; filename="report.pdf"`)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Write(result)
	default:
		writeJSON(w, http.StatusOK, json.RawMessage(result))
	}
}

// POST /api/agents/{id}/stream
func (s *HTTPServer) HandleStreamData(w http.ResponseWriter, r *http.Request) {
	agentID := chi.URLParam(r, "id")

	if err := s.router.StreamData(agentID); err != nil {
		if errors.Is(err, commandrouter.ErrAgentNotFound) && s.store != nil {
			records, dbErr := s.store.GetAgentsByIDs(r.Context(), []string{agentID})
			if dbErr != nil {
				logger.Error("db lookup for stream agent %s failed: %v", agentID, dbErr)
			} else if _, known := records[agentID]; known {
				http.Error(w, "agent disconnected", http.StatusServiceUnavailable)
				return
			}
		}
		writeError(w, err)
		return
	}

	w.WriteHeader(http.StatusAccepted)
}

// POST /api/agents/{id}/send
func (s *HTTPServer) HandleSendData(w http.ResponseWriter, r *http.Request) {
	agentID := chi.URLParam(r, "id")

	var req pbt.SendDataRequest
	if err := protojson.Unmarshal(readBody(r), &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	if err := s.router.SendData(agentID); err != nil {
		writeError(w, err)
		return
	}

	w.WriteHeader(http.StatusAccepted)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)

	if m, ok := v.(proto.Message); ok {
		data, err := protojson.Marshal(m)
		if err != nil {
			logger.Error("protojson marshal failed: %v", err)
			return
		}
		w.Write(data)
		return
	}

	if err := json.NewEncoder(w).Encode(v); err != nil {
		logger.Error("json encode failed: %v", err)
	}
}

func writeError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, commandrouter.ErrAgentNotFound):
		http.Error(w, "agent not found", http.StatusNotFound)
	case errors.Is(err, commandrouter.ErrAgentDisconnected):
		http.Error(w, "agent disconnected", http.StatusServiceUnavailable)
	default:
		logger.Error("internal error: %v", err)
		http.Error(w, "internal server error", http.StatusInternalServerError)
	}
}

func readBody(r *http.Request) []byte {
	defer r.Body.Close()
	data, _ := io.ReadAll(r.Body)
	return data
}

func optionalTrimmed(s string) *string {
	if trimmed := strings.TrimSpace(s); trimmed != "" {
		return &trimmed
	}
	return nil
}

func analysisSeries(pairs [][2]string) ([]dbstore.SeriesFilter, error) {
	if len(pairs) == 0 {
		return nil, nil
	}
	seen := make(map[dbstore.SeriesFilter]struct{}, len(pairs)*2)
	series := make([]dbstore.SeriesFilter, 0, len(pairs)*2)
	for _, pair := range pairs {
		for _, key := range pair {
			metricType, deviceID, ok := parseSeriesKey(key)
			if !ok {
				return nil, errors.New("invalid pair")
			}
			filter := dbstore.SeriesFilter{MetricType: metricType, DeviceID: deviceID}
			if _, exists := seen[filter]; exists {
				continue
			}
			seen[filter] = struct{}{}
			series = append(series, filter)
		}
	}
	return series, nil
}

func parseSeriesKey(key string) (int16, string, bool) {
	metric, device, ok := strings.Cut(key, "@")
	if !ok || metric == "" || device == "" || metric == "METRIC_TYPE_UNSPECIFIED" {
		return 0, "", false
	}
	value, known := pbt.MetricType_value[metric]
	if !known || value < 0 || value > math.MaxInt16 {
		return 0, "", false
	}
	return int16(value), device, true
}

func parseTimeRange(r *http.Request) (time.Time, time.Time, error) {
	return parseTimeRangeValues(r.URL.Query()["from"], r.URL.Query()["to"])
}

func parseTimeRangeValues(fromValues, toValues []string) (time.Time, time.Time, error) {
	to := time.Now()
	for _, v := range toValues {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return time.Time{}, time.Time{}, err
		}
		to = t
	}

	from := to.Add(-time.Hour)
	for _, v := range fromValues {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return time.Time{}, time.Time{}, err
		}
		from = t
	}

	return from.UTC(), to.UTC(), nil
}
