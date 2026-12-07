from __future__ import annotations

import pytest
from pydantic import ValidationError

from volta_analysis.analysis import describe, group_by_series, run
from volta_analysis.metric_io import parse_csv
from volta_analysis.model import (
    AnalysisOptions,
    AnalysisRequest,
    EnergyBaseline,
    Point,
    series_key,
)

X = series_key("METRIC_TYPE_CPU_UTILIZATION", "system")
Y = series_key("METRIC_TYPE_CPU_POWER_PACKAGE", "system")
T = series_key("METRIC_TYPE_CPU_TEMPERATURE", "system")


def request(sigma: float = 3.0, pairs: list[tuple[str, str]] | None = None) -> AnalysisRequest:
    points, _ = parse_csv("tests/fixtures/sample_dump.csv")
    return AnalysisRequest(
        source="csv",
        points=points,
        options=AnalysisOptions(
            bucket_seconds=10, sigma=sigma, min_points=2, pairs=pairs or [(X, Y)]
        ),
    )


def test_describe_matches_expected_values() -> None:
    points, _ = parse_csv("tests/fixtures/sample_dump.csv")
    grouped = group_by_series(points)

    stats = describe(grouped[X])

    assert stats is not None
    assert stats.count == 12
    assert stats.min == 10
    assert stats.max == 120
    assert stats.mean == pytest.approx(65)
    assert stats.median == pytest.approx(65)
    assert stats.stddev == pytest.approx(34.5195, rel=1e-4)


def test_run_computes_rollups_anomalies_and_regression() -> None:
    result = run(request(sigma=2.5))

    assert len(result.series) == 3
    utilisation = next(
        series for series in result.series if series.metric_type.endswith("UTILIZATION")
    )
    assert utilisation.count == 12

    rollup = next(item for item in result.rollups if item.metric_type.endswith("UTILIZATION"))
    assert len(rollup.points) == 2
    assert rollup.points[0].count == 9
    assert rollup.points[1].count == 3

    assert len(result.anomalies) == 1
    assert result.anomalies[0].metric_type.endswith("TEMPERATURE")
    assert result.anomalies[0].value == 2000

    assert len(result.correlations) == 1
    assert result.correlations[0].pearson_r == pytest.approx(1.0, abs=1e-9)
    assert result.regressions[0].slope == pytest.approx(2.0, rel=1e-6)
    assert result.regressions[0].intercept == pytest.approx(5.0, rel=1e-4)
    assert result.regressions[0].r_squared == pytest.approx(1.0)


def test_missing_pair_is_reported() -> None:
    result = run(request(pairs=[(X, "METRIC_TYPE_GPU_POWER@system")]))

    assert result.correlations == []
    assert any("pair not found" in warning for warning in result.warnings)


def test_shifted_timestamps_still_correlate() -> None:
    points: list[Point] = []
    for index in range(20):
        timestamp = index * 1_000_000_000
        points.append(
            Point(
                metric_type="CPU_UTILIZATION",
                device_id="system",
                timestamp_ns=timestamp,
                value=index + 1,
            )
        )
        points.append(
            Point(
                metric_type="RAM_USED",
                device_id="system",
                timestamp_ns=timestamp + 137_000_000,
                value=2 * (index + 1) + 5,
            )
        )

    result = run(
        AnalysisRequest(
            source="database",
            points=points,
            options=AnalysisOptions(
                bucket_seconds=1,
                min_points=8,
                pairs=[("CPU_UTILIZATION@system", "RAM_USED@system")],
            ),
        )
    )

    assert result.correlations[0].pearson_r == pytest.approx(1.0)
    assert result.correlations[0].n == 20
    assert result.regressions[0].slope == pytest.approx(2.0)
    assert result.regressions[0].intercept == pytest.approx(5.0)


def test_insufficient_overlap_is_reported() -> None:
    points = [
        Point(metric_type="A", device_id="system", timestamp_ns=1, value=1.0),
        Point(metric_type="B", device_id="system", timestamp_ns=1, value=2.0),
    ]

    result = run(
        AnalysisRequest(
            source="database",
            points=points,
            options=AnalysisOptions(min_points=8, pairs=[("A@system", "B@system")]),
        )
    )

    assert result.warnings
    assert "overlapping buckets" in result.warnings[0]


def test_empty_input_is_reported() -> None:
    result = run(AnalysisRequest(source="csv"))

    assert result.series == []
    assert result.moving_averages == []
    assert result.warnings == ["no samples to analyse"]


def test_moving_averages_follow_sorted_finite_samples_with_duplicates() -> None:
    points = [
        Point(metric_type="A", device_id="system", timestamp_ns=ts, value=value)
        for ts, value in [
            (5, 8),
            (0, float("nan")),
            (3, 4),
            (1, 0),
            (2, float("inf")),
            (3, 2),
            (4, float("-inf")),
            (6, -2),
            (7, float("nan")),
        ]
    ]
    result = run(
        AnalysisRequest(
            source="csv", points=points, options=AnalysisOptions(sma_period=3, ema_period=4)
        )
    )

    series = result.moving_averages[0]
    assert (series.metric_type, series.device_id) == ("A", "system")
    assert [point.timestamp_ns for point in series.points] == [1, 3, 3, 5, 6]
    assert [point.sma for point in series.points] == [None, None, 2, 14 / 3, 8 / 3]
    assert [point.ema for point in series.points] == pytest.approx([0, 1.6, 1.76, 4.256, 1.7536])
    assert series.model_dump(mode="json")["points"][0] == {"timestamp_ns": 1, "sma": None, "ema": 0}


def test_moving_averages_with_period_one_match_each_sample_per_series() -> None:
    samples = [("A", "cpu", 2, 0), ("A", "gpu", 1, 32), ("A", "cpu", 1, -9), ("B", "cpu", 2, 3)]
    points = [
        Point(metric_type=metric, device_id=device, timestamp_ns=ts, value=value)
        for metric, device, ts, value in samples
    ]
    result = run(
        AnalysisRequest(
            source="database", points=points, options=AnalysisOptions(sma_period=1, ema_period=1)
        )
    )

    assert {
        (series.metric_type, series.device_id): [
            (p.timestamp_ns, p.sma, p.ema) for p in series.points
        ]
        for series in result.moving_averages
    } == {
        ("A", "cpu"): [(1, -9, -9), (2, 0, 0)],
        ("A", "gpu"): [(1, 32, 32)],
        ("B", "cpu"): [(2, 3, 3)],
    }


def test_moving_averages_use_default_periods() -> None:
    points = [
        Point(metric_type="A", device_id="system", timestamp_ns=ts, value=22 if ts >= 9 else 0)
        for ts in range(11)
    ]
    result = run(AnalysisRequest(source="csv", points=points))

    averages = result.moving_averages[0].points
    assert [point.sma for point in averages] == [None] * 9 + [2.2, 4.4]
    assert [point.ema for point in averages] == pytest.approx([0] * 9 + [4, 4 + 36 / 11])


def test_moving_average_window_recovers_after_large_sample_leaves() -> None:
    points = [
        Point(metric_type="A", device_id="system", timestamp_ns=ts, value=value)
        for ts, value in enumerate([1e16, 1, 2])
    ]
    result = run(
        AnalysisRequest(source="csv", points=points, options=AnalysisOptions(sma_period=2))
    )

    assert result.moving_averages[0].points[-1].sma == 1.5


def test_moving_averages_skip_series_without_finite_values() -> None:
    points = [
        Point(metric_type="A", device_id="system", timestamp_ns=1, value=float("nan")),
        Point(metric_type="B", device_id="system", timestamp_ns=1, value=0),
    ]
    result = run(
        AnalysisRequest(
            source="csv", points=points, options=AnalysisOptions(pairs=[("A@system", "B@system")])
        )
    )

    assert [series.metric_type for series in result.moving_averages] == ["B"]
    assert result.moving_averages[0].points[0].sma is None
    assert result.moving_averages[0].points[0].ema == 0
    assert result.correlations == []
    assert result.warnings == ["A@system: no finite values"]
    assert run(AnalysisRequest(source="csv", points=points[:1])).moving_averages == []


@pytest.mark.parametrize("field", ["sma_period", "ema_period"])
@pytest.mark.parametrize("value", [0, -1, 1.5, True, "2", None])
def test_moving_average_periods_require_positive_integers(field: str, value: object) -> None:
    with pytest.raises(ValidationError) as exc_info:
        AnalysisOptions.model_validate({field: value})

    assert exc_info.value.errors()[0]["loc"] == (field,)


def test_baseline_key_controls_delta_mean_pct() -> None:
    points = [
        Point(metric_type=metric, device_id="system", timestamp_ns=index, value=value)
        for metric, values in [("A", [10.0, 10.0]), ("B", [20.0, 20.0]), ("C", [5.0, 5.0])]
        for index, value in enumerate(values)
    ]

    result = run(
        AnalysisRequest(
            source="database",
            points=points,
            options=AnalysisOptions(baseline_key="B@system"),
        )
    )

    assert [stats.delta_mean_pct for stats in result.series] == [-50.0, 0.0, -75.0]
    assert result.warnings == []


def test_missing_baseline_is_reported() -> None:
    result = run(
        AnalysisRequest(
            source="database",
            points=[Point(metric_type="A", device_id="system", timestamp_ns=1, value=2.0)],
            options=AnalysisOptions(baseline_key="missing@system"),
        )
    )

    assert result.series[0].delta_mean_pct is None
    assert result.warnings == ["baseline not found: missing@system"]


def test_energy_delay_interval_average_uses_later_sample_per_step() -> None:
    points = [
        Point(
            metric_type="METRIC_TYPE_CPU_POWER_PACKAGE",
            device_id="cpu:s0",
            timestamp_ns=index * 2_000_000_000,
            value=value,
        )
        for index, value in enumerate([10.0, 20.0, 30.0])
    ]

    result = run(
        AnalysisRequest(
            source="database",
            points=points,
            options=AnalysisOptions(bucket_seconds=60, eds_k=2.0),
        )
    )

    score = result.energy_delays[0]
    # Steps: 20W * 2s + 30W * 2s = 100 J over 4s
    assert score.energy_j == pytest.approx(100.0)
    assert score.duration_sec == pytest.approx(4.0)
    assert score.mean_power_w == pytest.approx(25.0)
    assert score.edp == pytest.approx(400.0)
    assert score.ed2p == pytest.approx(1600.0)
    assert score.alpha == pytest.approx((2.0 - 1.0) / (2.0 * 100.0))
    assert score.beta == pytest.approx(1.0 / (2.0 * 4.0))
    assert score.eds == pytest.approx(1.0)


def test_energy_delay_trapezoid_time_weights_irregular_samples() -> None:
    points = [
        Point(
            metric_type="METRIC_TYPE_GPU_POWER",
            device_id="gpu:0",
            timestamp_ns=timestamp_ns,
            value=value,
        )
        for timestamp_ns, value in [(0, 0.0), (1_000_000_000, 10.0), (3_000_000_000, 10.0)]
    ]

    result = run(AnalysisRequest(source="database", points=points))

    score = result.energy_delays[0]
    # Steps: 0.5*(0+10)*1 + 0.5*(10+10)*2 = 25 J over 3s
    assert score.energy_j == pytest.approx(25.0)
    assert score.duration_sec == pytest.approx(3.0)
    assert score.mean_power_w == pytest.approx(25.0 / 3.0)
    assert score.edp == pytest.approx(75.0)
    assert score.ed2p == pytest.approx(225.0)
    assert score.eds is None
    assert score.alpha is None
    assert score.beta is None


def test_energy_delay_eds_against_explicit_baseline() -> None:
    points = [
        Point(
            metric_type="METRIC_TYPE_CPU_POWER_PACKAGE",
            device_id="cpu:s0",
            timestamp_ns=index * 1_000_000_000,
            value=5.0,
        )
        for index in range(11)
    ]

    baseline = EnergyBaseline(energy_j=100.0, duration_sec=10.0)
    key = "METRIC_TYPE_CPU_POWER_PACKAGE@cpu:s0"

    at_2 = run(
        AnalysisRequest(
            source="database",
            points=points,
            options=AnalysisOptions(eds_k=2.0, energy_baselines={key: baseline}),
        )
    ).energy_delays[0]
    assert at_2.energy_j == pytest.approx(50.0)
    assert at_2.duration_sec == pytest.approx(10.0)
    assert at_2.alpha == pytest.approx(1.0 / (2.0 * 100.0))
    assert at_2.beta == pytest.approx(1.0 / (2.0 * 10.0))
    assert at_2.eds == pytest.approx(0.75)

    at_15 = run(
        AnalysisRequest(
            source="database",
            points=points,
            options=AnalysisOptions(eds_k=1.5, energy_baselines={key: baseline}),
        )
    ).energy_delays[0]
    assert at_15.alpha == pytest.approx(0.5 / (1.5 * 100.0))
    assert at_15.beta == pytest.approx(1.0 / (1.5 * 10.0))
    assert at_15.eds == pytest.approx(5.0 / 6.0)


def test_energy_delay_eds_is_none_when_explicit_baselines_miss_series() -> None:
    points = [
        Point(
            metric_type="METRIC_TYPE_GPU_POWER",
            device_id="gpu:0",
            timestamp_ns=index * 1_000_000_000,
            value=10.0,
        )
        for index in range(4)
    ]

    result = run(
        AnalysisRequest(
            source="database",
            points=points,
            options=AnalysisOptions(
                eds_k=2.0,
                energy_baselines={
                    "METRIC_TYPE_GPU_POWER@gpu:1": EnergyBaseline(
                        energy_j=30.0, duration_sec=3.0
                    )
                },
            ),
        )
    )

    score = result.energy_delays[0]
    assert score.edp == pytest.approx(90.0)
    assert score.eds is None
    assert score.alpha is None
    assert score.beta is None


@pytest.mark.parametrize("value", [1.0, 0.5, 0.0, -2.0])
def test_eds_k_must_be_greater_than_one(value: float) -> None:
    with pytest.raises(ValidationError) as exc_info:
        AnalysisOptions.model_validate({"eds_k": value})

    assert exc_info.value.errors()[0]["loc"] == ("eds_k",)


def test_energy_delay_refuses_to_interpolate_across_gap() -> None:
    points = [
        Point(
            metric_type="METRIC_TYPE_GPU_POWER",
            device_id="gpu:0",
            timestamp_ns=index * 1_000_000_000 if index < 3 else 100_000_000_000,
            value=10.0,
        )
        for index in range(4)
    ]

    result = run(AnalysisRequest(source="database", points=points))

    assert result.energy_delays == []
    assert any("power gap too large" in warning for warning in result.warnings)


def test_energy_delay_single_sample_scores_zero() -> None:
    points = [
        Point(
            metric_type="METRIC_TYPE_GPU_POWER",
            device_id="gpu:0",
            timestamp_ns=1_000_000_000,
            value=10.0,
        )
    ]

    result = run(
        AnalysisRequest(source="database", points=points, options=AnalysisOptions(eds_k=2.0))
    )

    score = result.energy_delays[0]
    assert (score.energy_j, score.duration_sec, score.edp, score.ed2p) == (0.0, 0.0, 0.0, 0.0)
    assert score.eds is None
    assert score.alpha is None
    assert score.beta is None
