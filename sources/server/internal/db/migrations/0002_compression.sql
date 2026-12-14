-- +goose Up
-- +goose NO TRANSACTION
ALTER TABLE metrics SET (
    timescaledb.enable_columnstore,
    timescaledb.segmentby = 'agent_id, metric_type, device_id',
    timescaledb.orderby = 'ts DESC'
);

CALL add_columnstore_policy('metrics', after => INTERVAL '1 day', if_not_exists => true);

-- +goose Down
-- +goose NO TRANSACTION
CALL remove_columnstore_policy('metrics', if_exists => true);

SELECT decompress_chunk(c, true) FROM show_chunks('metrics') c;

ALTER TABLE metrics SET (timescaledb.enable_columnstore = false);
