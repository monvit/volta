-- +goose Up
CREATE TABLE IF NOT EXISTS agents (
    id          UUID        PRIMARY KEY,
    hostname    TEXT        NOT NULL DEFAULT '',
    agent_alias TEXT        NOT NULL DEFAULT '',
    user_alias  TEXT,
    first_seen  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- +goose Down
DROP TABLE IF EXISTS agents;
