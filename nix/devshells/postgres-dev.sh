#!/bin/sh
set -eu

PGDATA="${PGDATA:-$PWD/.data/postgres}"
mkdir -p "$PGDATA"

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  initdb \
    --pgdata="$PGDATA" \
    --username=volta \
    --auth=trust \
    --encoding=UTF8 \
    --locale=C \
    --no-instructions
fi

if [ ! -f "$PGDATA/.volta-created" ]; then
  pg_ctl -D "$PGDATA" -w start \
    -o "-c listen_addresses=127.0.0.1 -c port=5432 -c unix_socket_directories=$PGDATA -c shared_preload_libraries=timescaledb"
  if ! psql -h 127.0.0.1 -p 5432 -U volta -d postgres -tAc \
    "SELECT 1 FROM pg_database WHERE datname = 'volta'" | grep -q 1; then
    createdb -h 127.0.0.1 -p 5432 -U volta volta
  fi
  pg_ctl -D "$PGDATA" -w stop
  touch "$PGDATA/.volta-created"
fi

exec postgres \
  -D "$PGDATA" \
  -c listen_addresses=127.0.0.1 \
  -c port=5432 \
  -c unix_socket_directories="$PGDATA" \
  -c shared_preload_libraries=timescaledb
