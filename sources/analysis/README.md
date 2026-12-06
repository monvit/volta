# Analysis

Shared metrics analysis core for Volta. The same code powers:

- **CLI** — local analysis of the agent's `dump_*.csv` files,
- **HTTP sidecar** — analysis of data fetched from TimescaleDB by the Go server on demand from the dashboard.

Full description of computations, parameters, warnings and mathematical limits is in `docs/pl/ANALYSIS.md`.

## Structure

| File | Role |
|------|------|
| `src/volta_analysis/model.py` | Input/output contract (Pydantic), shared by CLI and API |
| `src/volta_analysis/metric_io.py` | Input adapters: agent CSV and database rows |
| `src/volta_analysis/analysis.py` | Pure analytical functions, no I/O |
| `src/volta_analysis/cli.py` | `volta-analyze` (argparse) |
| `src/volta_analysis/api.py` | FastAPI: `POST /analyze`, `POST /report`, `GET /healthz` |
| `src/volta_analysis/report.py` | PDF report generation (vector charts) |

## Running

Requires Python 3.12 or newer and `uv`.

```bash
uv sync --frozen
uv run volta-analyze "/var/lib/volta/dumps/dump_2026-12-06 18:29:00.123456789.csv" --json
uv run volta-analyze dump.csv --pair \
  METRIC_TYPE_CPU_UTILIZATION@system,METRIC_TYPE_CPU_POWER_PACKAGE@cpu=0/0
uv run volta-analyze dump.csv --sma-period 20 --ema-period 20 --pdf --output report.pdf
uv run uvicorn volta_analysis.api:app --host 0.0.0.0 --port 8000
```

`volta export start` writes each dump in the export directory, `/var/lib/volta/dumps` by default. The file name is `dump_` plus the UTC timestamp, and that timestamp contains a space, so quote the path.

The CSV has a `metric_type;device_id;timestamp;value` header (`;` despite the `.csv` extension), timestamps in nanoseconds, and enum names from `sources/proto/types/metric.proto`. A dump records a CPU as `cpu=<socket>/<core>` (`cpu=0/0`). The database stores that same CPU as `cpu:s0` when the core index is 0, and as `cpu:s<socket>-c<core>` otherwise (`cpu:s0-c2`). Samples with no device use `system` on both sides. Other devices differ the same way: a dump uses `gpu=…`, `disk=…`, and `net_ifindex=…`; the database uses `gpu:…`, `disk:…`, and `net:ifindex…`. Use the device ids from that file in `--pair`. The Go server maps the numeric `metric_type` to the enum name and sends the stored device id to the sidecar.

## Output

`AnalysisResult` contains `series` (descriptive stats), `rollups` (bucketed aggregates of `bucket_seconds`), `moving_averages` (SMA and EMA), `anomalies` (deviation > `sigma`), `correlations` (Pearson), `regressions` (OLS `y = a*x + b` and R²) and `warnings`.

SMA and EMA are computed per series in time order, skipping non-finite samples. `sma_period` and `ema_period` denote the number of samples and default to 10. SMA is `null` until the full window is collected; EMA starts from the first sample.

Correlations and regressions are computed on bucket means (`bucket_seconds`) of two series, not on matching timestamps. `n` is the number of overlapping buckets and must be at least `min_points`. Statistics use population standard deviation (ddof=0).

The PDF report includes a summary, up to 50 items per section, and vector charts of each series' trend (bucket mean, SMA, EMA; up to 12 series) and correlation scatter plots with regression lines (up to 6 pairs).

## Tests and lint

```bash
uv run pytest
uv run ruff check .
uv run ruff format --check .
```