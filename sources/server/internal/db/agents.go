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

// EffectiveAlias returns the user-set alias override when present, falling back
// to the agent-reported alias.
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

	var rec AgentRecord
	err := s.pool.QueryRow(
		ctx,
		`INSERT INTO agents (id, hostname, agent_alias, first_seen, last_seen)
		 VALUES ($1, $2, $3, $4, $4)
		 ON CONFLICT (id) DO UPDATE SET
		     hostname    = EXCLUDED.hostname,
		     agent_alias = EXCLUDED.agent_alias,
		     last_seen   = EXCLUDED.last_seen
		 RETURNING id::text, hostname, agent_alias, user_alias, first_seen, last_seen`,
		id, hostname, agentAlias, seenAt.UTC(),
	).Scan(&rec.ID, &rec.Hostname, &rec.AgentAlias, &rec.UserAlias, &rec.FirstSeen, &rec.LastSeen)
	if err != nil {
		return AgentRecord{}, fmt.Errorf("db: upsert agent %s: %w", id, err)
	}
	return rec, nil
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
