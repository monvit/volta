package db

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var ErrAgentNotFound = errors.New("db: agent not found")

type AgentRecord struct {
	ID         string
	Hostname   string
	AgentAlias string
	UserAlias  *string
	FirstSeen  time.Time
	LastSeen   time.Time
}

func (r AgentRecord) EffectiveAlias() string {
	if r.UserAlias != nil && *r.UserAlias != "" {
		return *r.UserAlias
	}
	return r.AgentAlias
}

func (s *Store) UpsertAgent(ctx context.Context, id, hostname, agentAlias string, seenAt time.Time) (AgentRecord, error) {
	if _, err := uuid.Parse(id); err != nil {
		return AgentRecord{}, fmt.Errorf("db: invalid agent id %q: %w", id, err)
	}
	if seenAt.IsZero() {
		seenAt = time.Now().UTC()
	}

	var rec AgentRecord
	err := s.pool.QueryRow(
		ctx,
		`INSERT INTO agents (id, hostname, agent_alias, first_seen, last_seen)
		 VALUES ($1, $2, $3, $4, $4)
		 ON CONFLICT (id) DO UPDATE SET
		     hostname    = EXCLUDED.hostname,
		     agent_alias = EXCLUDED.agent_alias,
		     first_seen  = LEAST(agents.first_seen, EXCLUDED.first_seen),
		     last_seen   = GREATEST(agents.last_seen, EXCLUDED.last_seen)
		 RETURNING id::text, hostname, agent_alias, user_alias, first_seen, last_seen`,
		id, hostname, agentAlias, seenAt.UTC(),
	).Scan(&rec.ID, &rec.Hostname, &rec.AgentAlias, &rec.UserAlias, &rec.FirstSeen, &rec.LastSeen)
	if err != nil {
		return AgentRecord{}, fmt.Errorf("db: upsert agent %s: %w", id, err)
	}
	return rec, nil
}

func (s *Store) GetAgentsByIDs(ctx context.Context, ids []string) (map[string]AgentRecord, error) {
	validIDs := make([]string, 0, len(ids))
	for _, id := range ids {
		if _, err := uuid.Parse(id); err == nil {
			validIDs = append(validIDs, id)
		}
	}
	if len(validIDs) == 0 {
		return nil, nil
	}

	rows, err := s.pool.Query(
		ctx,
		`SELECT id::text, hostname, agent_alias, user_alias, first_seen, last_seen
		 FROM agents
		 WHERE id = ANY(($1::text[])::uuid[])`,
		validIDs,
	)
	if err != nil {
		return nil, fmt.Errorf("db: get agents: %w", err)
	}
	defer rows.Close()

	out := make(map[string]AgentRecord, len(validIDs))
	for rows.Next() {
		var rec AgentRecord
		if err := rows.Scan(&rec.ID, &rec.Hostname, &rec.AgentAlias, &rec.UserAlias, &rec.FirstSeen, &rec.LastSeen); err != nil {
			return nil, fmt.Errorf("db: scan agent: %w", err)
		}
		out[rec.ID] = rec
	}
	return out, rows.Err()
}

func (s *Store) TouchAgentLastSeen(ctx context.Context, id string, seenAt time.Time) error {
	if _, err := uuid.Parse(id); err != nil {
		return fmt.Errorf("db: invalid agent id %q: %w", id, err)
	}

	_, err := s.pool.Exec(
		ctx,
		`UPDATE agents SET last_seen = GREATEST(last_seen, $2) WHERE id = $1`,
		id, seenAt.UTC(),
	)
	if err != nil {
		return fmt.Errorf("db: touch agent last_seen %s: %w", id, err)
	}
	return nil
}

func (s *Store) ListAgents(ctx context.Context) ([]AgentRecord, error) {
	rows, err := s.pool.Query(
		ctx,
		`SELECT id::text, hostname, agent_alias, user_alias, first_seen, last_seen
		 FROM agents
		 ORDER BY last_seen DESC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("db: list agents: %w", err)
	}
	defer rows.Close()

	var out []AgentRecord
	for rows.Next() {
		var rec AgentRecord
		if err := rows.Scan(&rec.ID, &rec.Hostname, &rec.AgentAlias, &rec.UserAlias, &rec.FirstSeen, &rec.LastSeen); err != nil {
			return nil, fmt.Errorf("db: scan agent: %w", err)
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("db: iterate agents: %w", err)
	}
	return out, nil
}

func (s *Store) SetAgentUserAlias(ctx context.Context, id string, userAlias *string) (AgentRecord, error) {
	if _, err := uuid.Parse(id); err != nil {
		return AgentRecord{}, ErrAgentNotFound
	}

	var rec AgentRecord
	err := s.pool.QueryRow(
		ctx,
		`UPDATE agents
		 SET user_alias = $2
		 WHERE id = $1
		 RETURNING id::text, hostname, agent_alias, user_alias, first_seen, last_seen`,
		id, userAlias,
	).Scan(&rec.ID, &rec.Hostname, &rec.AgentAlias, &rec.UserAlias, &rec.FirstSeen, &rec.LastSeen)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return AgentRecord{}, ErrAgentNotFound
		}
		return AgentRecord{}, fmt.Errorf("db: set agent alias %s: %w", id, err)
	}
	return rec, nil
}
