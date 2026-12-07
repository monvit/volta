"""Pure, transport-independent analysis of metric series."""

from __future__ import annotations

import math
from collections import defaultdict, deque
from collections.abc import Iterable

import numpy as np

from volta_analysis.model import (
    AnalysisOptions,
    AnalysisRequest,
    AnalysisResult,
    Anomaly,
    Correlation,
    EnergyDelayScore,
    MovingAveragePoint,
    MovingAverageSeries,
    Point,
    Regression,
    Rollup,
    RollupPoint,
    SeriesStats,
    series_key,
)


def run(request: AnalysisRequest) -> AnalysisResult:
    result = AnalysisResult(source=request.source)
    result.warnings.extend(request.notices)
    options = request.options
    grouped = group_by_series(request.points)

    if not grouped:
        result.warnings.append("no samples to analyse")
        return result

    rollups_by_key: dict[str, Rollup] = {}
    for key, points in grouped.items():
        stats = describe(points)
        if stats is None:
            result.warnings.append(f"{key}: no finite values")
            continue
        result.series.append(stats)
        current = rollup(points, options.bucket_seconds)
        rollups_by_key[key] = current
        result.rollups.append(current)
        result.moving_averages.append(moving_average(points, options))
        result.anomalies.extend(detect_anomalies(points, options.sigma))

    baseline_stats = result.series[0] if result.series else None
    if options.baseline_key:
        baseline_stats = next(
            (
                stats
                for stats in result.series
                if series_key(stats.metric_type, stats.device_id) == options.baseline_key
            ),
            None,
        )
        if baseline_stats is None:
            result.warnings.append(f"baseline not found: {options.baseline_key}")
    for stats in result.series:
        stats.delta_mean_pct = delta_mean_pct(stats, baseline_stats)

    for x, y in options.pairs:
        if x not in grouped or y not in grouped:
            result.warnings.append(f"pair not found: {x} / {y}")
            continue
        if x not in rollups_by_key or y not in rollups_by_key:
            continue

        xs, ys = align(rollups_by_key[x], rollups_by_key[y])
        if xs.size < options.min_points:
            result.warnings.append(
                f"{x} / {y}: only {xs.size} overlapping buckets (min {options.min_points})"
            )
            continue
        if np.std(xs) == 0 or np.std(ys) == 0:
            result.warnings.append(f"{x} / {y}: constant series, correlation undefined")
            continue

        pearson_r = float(np.corrcoef(xs, ys)[0, 1])
        result.correlations.append(Correlation(x=x, y=y, pearson_r=pearson_r, n=int(xs.size)))

        slope, intercept = np.polyfit(xs, ys, 1)
        result.regressions.append(
            Regression(
                x=x,
                y=y,
                slope=float(slope),
                intercept=float(intercept),
                r_squared=pearson_r**2,
                n=int(xs.size),
            )
        )

    integrated_power: dict[str, tuple[float, float]] = {}
    for stats in result.series:
        if "POWER" not in stats.metric_type:
            continue
        key = series_key(stats.metric_type, stats.device_id)
        integrated = integrate_power(
            grouped[key], interval_average=stats.metric_type in INTERVAL_AVERAGE_METRICS
        )
        if integrated is None:
            result.warnings.append(f"{key}: power gap too large, energy-delay undefined")
            continue
        integrated_power[key] = integrated

    for stats in result.series:
        key = series_key(stats.metric_type, stats.device_id)
        if key not in integrated_power:
            continue
        energy_j, duration_sec = integrated_power[key]
        baseline_ref = _resolve_energy_baseline(
            key, energy_j, duration_sec, options, integrated_power
        )
        result.energy_delays.append(
            compute_energy_delay(
                stats,
                energy_j=energy_j,
                duration_sec=duration_sec,
                eds_k=options.eds_k,
                baseline_ref=baseline_ref,
            )
        )

    return result


def group_by_series(points: Iterable[Point]) -> dict[str, list[Point]]:
    grouped: dict[str, list[Point]] = defaultdict(list)
    for point in points:
        grouped[series_key(point.metric_type, point.device_id)].append(point)
    for series in grouped.values():
        series.sort(key=lambda point: point.timestamp_ns)
    return dict(grouped)


def describe(points: list[Point]) -> SeriesStats | None:
    values = np.asarray([point.value for point in points], dtype=float)
    finite = values[np.isfinite(values)]
    if finite.size == 0:
        return None

    return SeriesStats(
        metric_type=points[0].metric_type,
        device_id=points[0].device_id,
        count=int(finite.size),
        first=float(finite[0]),
        last=float(finite[-1]),
        min=float(np.min(finite)),
        max=float(np.max(finite)),
        mean=float(np.mean(finite)),
        median=float(np.median(finite)),
        stddev=float(np.std(finite)),
    )


def rollup(points: list[Point], bucket_seconds: int) -> Rollup:
    bucket_ns = bucket_seconds * 1_000_000_000
    buckets: dict[int, list[float]] = defaultdict(list)
    for point in points:
        if math.isfinite(point.value):
            buckets[point.timestamp_ns // bucket_ns].append(point.value)

    return Rollup(
        metric_type=points[0].metric_type,
        device_id=points[0].device_id,
        bucket_seconds=bucket_seconds,
        points=[
            RollupPoint(
                bucket_ns=index * bucket_ns,
                count=len(values),
                mean=float(np.mean(values)),
                min=float(np.min(values)),
                max=float(np.max(values)),
            )
            for index, values in sorted(buckets.items())
        ],
    )


def moving_average(points: list[Point], options: AnalysisOptions) -> MovingAverageSeries:
    sma_period = options.sma_period
    alpha = 2 / (options.ema_period + 1)
    units_per_value = math.ulp(0.0).as_integer_ratio()[1]
    window_scale = units_per_value * sma_period
    window: deque[int] = deque()
    total = 0
    ema: float | None = None
    averages: list[MovingAveragePoint] = []

    for point in points:
        value = point.value
        if not math.isfinite(value):
            continue

        if len(window) == sma_period:
            total -= window.popleft()
        numerator, denominator = value.as_integer_ratio()
        units = numerator * (units_per_value // denominator)
        window.append(units)
        total += units
        sma = total / window_scale if len(window) == sma_period else None

        if ema is None or options.ema_period == 1:
            ema = value
        elif (ema < 0) == (value < 0):
            ema += alpha * (value - ema)
        else:
            ema = alpha * value + (1 - alpha) * ema

        averages.append(MovingAveragePoint(timestamp_ns=point.timestamp_ns, sma=sma, ema=ema))

    return MovingAverageSeries(
        metric_type=points[0].metric_type, device_id=points[0].device_id, points=averages
    )


def detect_anomalies(points: list[Point], sigma: float) -> list[Anomaly]:
    values = np.asarray([point.value for point in points], dtype=float)
    finite = values[np.isfinite(values)]
    if finite.size < 2:
        return []

    mean = float(np.mean(finite))
    stddev = float(np.std(finite))
    if stddev == 0:
        return []

    return [
        Anomaly(
            metric_type=point.metric_type,
            device_id=point.device_id,
            timestamp_ns=point.timestamp_ns,
            value=point.value,
            z_score=abs(point.value - mean) / stddev,
        )
        for point in points
        if math.isfinite(point.value) and abs(point.value - mean) / stddev > sigma
    ]


def delta_mean_pct(stats: SeriesStats | None, baseline: SeriesStats | None) -> float | None:
    if not stats or not baseline or baseline.mean == 0:
        return None
    return ((stats.mean - baseline.mean) / abs(baseline.mean)) * 100.0


def delta_tone(pct: float | None) -> str:
    if pct is None or not math.isfinite(pct):
        return "neutral"
    if pct <= -2:
        return "good"
    if pct >= 5:
        return "bad"
    return "neutral"


INTERVAL_AVERAGE_METRICS = frozenset(
    {"METRIC_TYPE_CPU_POWER_PACKAGE", "METRIC_TYPE_CPU_POWER_CORES"}
)


def integrate_power(points: list[Point], interval_average: bool) -> tuple[float, float] | None:
    """Integrate power (W) over time, returning (energy J, duration s).

    CPU package/core samples from RAPL are already the average watts over
    the interval since the previous sample, so each step contributes
    ``right * dt``. Other power samples are instantaneous readings, so each
    step is a trapezoid ``0.5 * (left + right) * dt``; this makes the mean
    power time-weighted for irregularly spaced samples instead of a plain
    arithmetic mean of the readings.

    A step longer than twice the median step is a gap: the stored watts do
    not describe the hole, so interpolating across it would invent energy.
    Returns None for such series instead of a fabricated score.
    """
    finite = sorted(
        (point for point in points if math.isfinite(point.value)),
        key=lambda point: point.timestamp_ns,
    )
    steps: list[tuple[float, float, float]] = []
    for left, right in zip(finite, finite[1:], strict=False):
        dt = (right.timestamp_ns - left.timestamp_ns) / 1_000_000_000
        if dt > 0:
            steps.append((left.value, right.value, dt))
    if not steps:
        return 0.0, 0.0

    ordered = sorted(dt for _, _, dt in steps)
    median_step = ordered[len(ordered) // 2]
    if any(dt > 2 * median_step for _, _, dt in steps):
        return None

    energy = sum(
        right * dt if interval_average else 0.5 * (left + right) * dt for left, right, dt in steps
    )
    duration_sec = sum(dt for _, _, dt in steps)
    return energy, duration_sec


def _resolve_energy_baseline(
    key: str,
    energy_j: float,
    duration_sec: float,
    options: AnalysisOptions,
    integrated_power: dict[str, tuple[float, float]],
) -> tuple[float, float] | None:
    if options.eds_k is None:
        return None
    if options.energy_baselines:
        ref = options.energy_baselines.get(key)
        if ref is None:
            return None
        return ref.energy_j, ref.duration_sec
    if options.baseline_key:
        ref_tuple = integrated_power.get(options.baseline_key)
        if ref_tuple is None or ref_tuple[0] <= 0 or ref_tuple[1] <= 0:
            return None
        return ref_tuple
    if energy_j > 0 and duration_sec > 0:
        return energy_j, duration_sec
    return None


def compute_energy_delay(
    series_stats: SeriesStats,
    energy_j: float,
    duration_sec: float,
    eds_k: float | None = None,
    baseline_ref: tuple[float, float] | None = None,
) -> EnergyDelayScore:
    if duration_sec <= 0:
        return EnergyDelayScore(
            metric_type=series_stats.metric_type,
            device_id=series_stats.device_id,
            energy_j=0.0,
            duration_sec=0.0,
            mean_power_w=0.0,
            edp=0.0,
            ed2p=0.0,
            eds=None,
            alpha=None,
            beta=None,
        )

    mean_power_w = energy_j / duration_sec
    edp = energy_j * duration_sec
    ed2p = energy_j * (duration_sec**2)

    alpha: float | None = None
    beta: float | None = None
    eds: float | None = None
    if eds_k is not None and eds_k > 1 and baseline_ref is not None:
        e_ref, t_ref = baseline_ref
        if e_ref > 0 and t_ref > 0:
            alpha = (eds_k - 1.0) / (eds_k * e_ref)
            beta = 1.0 / (eds_k * t_ref)
            eds = alpha * energy_j + beta * duration_sec

    return EnergyDelayScore(
        metric_type=series_stats.metric_type,
        device_id=series_stats.device_id,
        energy_j=energy_j,
        duration_sec=duration_sec,
        mean_power_w=mean_power_w,
        edp=edp,
        ed2p=ed2p,
        eds=eds,
        alpha=alpha,
        beta=beta,
    )


def align(left: Rollup, right: Rollup) -> tuple[np.ndarray, np.ndarray]:
    """Join two series on bucket boundaries, using each bucket's mean.

    Collectors timestamp samples independently, so exact-timestamp joins almost
    never overlap on real data. Bucket means also give one point per interval.
    """
    left_values = {point.bucket_ns: point.mean for point in left.points}
    right_values = {point.bucket_ns: point.mean for point in right.points}
    common = sorted(left_values.keys() & right_values.keys())
    return (
        np.asarray([left_values[ts] for ts in common], dtype=float),
        np.asarray([right_values[ts] for ts in common], dtype=float),
    )
