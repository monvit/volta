import assert from "node:assert/strict";
import test from "node:test";
import {
  analysisReportFilename,
  attachDeltaAgainstBaseline,
  comparisonPayload,
  finiteRange,
  groupMetricPointsByDevice,
  multiWindowFromPreset,
  presetTimeShift,
  presetTodayVsYesterday,
  WINDOW_MS,
} from "./compare-runs.ts";

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const QUARTER = WINDOW_MS["15m"];

test("time-shift windows abut and share one duration", () => {
  const { a, b } = presetTimeShift(QUARTER, NOW);
  assert.deepEqual(b, { from: NOW - QUARTER, to: NOW });
  assert.deepEqual(a, { from: NOW - 2 * QUARTER, to: b.from });
});

test("today-vs-yesterday uses the elapsed span, and a day under a minute falls back to 24h", () => {
  const noon = new Date(2026, 5, 15, 12, 30, 0).getTime();
  const todayStart = new Date(2026, 5, 15).getTime();
  const yesterdayStart = new Date(2026, 5, 14).getTime();
  const elapsed = noon - todayStart;
  assert.deepEqual(presetTodayVsYesterday(noon), {
    a: { from: yesterdayStart, to: yesterdayStart + elapsed },
    b: { from: todayStart, to: noon },
  });

  const justAfterMidnight = new Date(2026, 5, 15, 0, 0, 30).getTime();
  assert.deepEqual(
    presetTodayVsYesterday(justAfterMidnight),
    presetTimeShift(WINDOW_MS["24h"], justAfterMidnight),
  );
});

test("custom ranges reject empty, inverted, and zero-length windows", () => {
  assert.equal(finiteRange(Number.NaN, 10), null);
  assert.equal(finiteRange(10, 10), null);
  assert.equal(finiteRange(20, 10), null);
  assert.equal(multiWindowFromPreset("custom", null, NOW), null);
  assert.deepEqual(multiWindowFromPreset("custom", { from: 10, to: 20 }, NOW), {
    from: 10,
    to: 20,
  });
  assert.deepEqual(multiWindowFromPreset("1h", { from: 10, to: 20 }, NOW), {
    from: NOW - WINDOW_MS["1h"],
    to: NOW,
  });
});

test("report names stay a single filename", () => {
  assert.equal(analysisReportFilename("agent/id 01"), "volta-agent-id-01-report.pdf");
  assert.equal(analysisReportFilename(""), "volta-analysis-report.pdf");
  assert.equal(analysisReportFilename("---"), "volta-analysis-report.pdf");
});

test("delta percent uses the matching baseline, treats zero as unknown, and falls back to the first series", () => {
  const [baseline, comparison] = attachDeltaAgainstBaseline([
    {
      result: {
        series: [
          { metric_type: "METRIC_TYPE_CPU_POWER_PACKAGE", device_id: "cpu:s0", mean: 40 },
          { metric_type: "METRIC_TYPE_CPU_POWER_PACKAGE", device_id: "cpu:s1", mean: 0 },
        ],
      },
    },
    {
      result: {
        series: [
          { metric_type: "METRIC_TYPE_CPU_POWER_PACKAGE", device_id: "cpu:s0", mean: 50 },
          { metric_type: "METRIC_TYPE_CPU_POWER_PACKAGE", device_id: "cpu:s1", mean: 10 },
          { metric_type: "METRIC_TYPE_GPU_POWER", device_id: "gpu=0", mean: 20 },
        ],
      },
    },
  ]);

  assert.deepEqual(
    baseline.result.series.map((series) => series.delta_mean_pct),
    [0, 0],
  );
  assert.deepEqual(
    comparison.result.series.map((series) => series.delta_mean_pct),
    [25, null, -50],
  );
});

test("a comparison without an energy baseline does not carry eds_k", () => {
  const baselines = {
    "METRIC_TYPE_CPU_POWER_PACKAGE@cpu:s0": { energy_j: 100, duration_sec: 10 },
  };
  const from = NOW - 60_000;

  assert.equal(comparisonPayload(from, NOW, 7, 3, "baseline", 2).eds_k, 2);
  assert.equal(comparisonPayload(from, NOW, 7, 3, "baseline", 2).energy_baselines, undefined);

  const scored = comparisonPayload(from, NOW, 7, 3, "comparison", 2, baselines);
  assert.equal(scored.eds_k, 2);
  assert.deepEqual(scored.energy_baselines, baselines);

  const unscored = comparisonPayload(from, NOW, 7, 3, "comparison", 2, {});
  assert.equal(unscored.eds_k, undefined);
  assert.equal(unscored.energy_baselines, undefined);

  const scoped = comparisonPayload(from, NOW, 200, 3, "baseline", 2, undefined, "gpu:0000:02:00.0");
  assert.equal(scoped.device_id, "gpu:0000:02:00.0");
});

test("groupMetricPointsByDevice separates multi-GPU samples cleanly in PCI and time order", () => {
  const grouped = groupMetricPointsByDevice([
    { ts: "2026-06-15T12:00:02Z", device_id: "gpu:0000:02:00.0", value: 210 },
    { ts: "2026-06-15T12:00:01Z", device_id: "gpu:0000:01:00.0", value: 150 },
    { ts: "2026-06-15T12:00:01Z", device_id: "gpu:0000:02:00.0", value: 205 },
    { ts: "2026-06-15T12:00:02Z", device_id: "gpu:0000:01:00.0", value: 160 },
    { ts: "invalid", device_id: "gpu:0000:01:00.0", value: 999 },
  ]);

  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].deviceId, "gpu:0000:01:00.0");
  assert.deepEqual(
    grouped[0].points.map((p) => p.value),
    [150, 160],
  );
  assert.equal(grouped[1].deviceId, "gpu:0000:02:00.0");
  assert.deepEqual(
    grouped[1].points.map((p) => p.value),
    [205, 210],
  );
});
