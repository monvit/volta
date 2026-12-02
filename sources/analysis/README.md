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

```bash
uv sync --frozen
uv run volta-analyze ../agent/build/dump_2026-....csv --json
uv run volta-analyze dump.csv --pair \
  METRIC_TYPE_CPU_UTILIZATION@system,METRIC_TYPE_CPU_POWER_PACKAGE@system
uv run volta-analyze dump.csv --sma-period 20 --ema-period 20 --pdf --output report.pdf
uv run uvicorn volta_analysis.api:app --host 0.0.0.0 --port 8000
```

The agent's CSV has a `metric_type;device_id;timestamp;value` header (`;` despite the `.csv` extension), timestamps in nanoseconds, and enum names from `sources/proto/types/metric.proto`. The Go server maps the numeric `metric_type` from the database to the same names before sending to the sidecar.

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