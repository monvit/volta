-- +goose Up
-- +goose NO TRANSACTION
SELECT decompress_chunk(c, true) FROM show_chunks('metrics') c;

UPDATE metrics SET device_id = '' WHERE device_id IS NULL;

ALTER TABLE metrics ALTER COLUMN device_id SET DEFAULT '';
ALTER TABLE metrics ALTER COLUMN device_id SET NOT NULL;

SELECT compress_chunk(c, true) FROM show_chunks('metrics', older_than => INTERVAL '1 day') c;

-- +goose Down
-- +goose NO TRANSACTION
SELECT decompress_chunk(c, true) FROM show_chunks('metrics') c;

ALTER TABLE metrics ALTER COLUMN device_id DROP NOT NULL;
ALTER TABLE metrics ALTER COLUMN device_id DROP DEFAULT;

UPDATE metrics SET device_id = NULL WHERE device_id = '';

SELECT compress_chunk(c, true) FROM show_chunks('metrics', older_than => INTERVAL '1 day') c;
