import assert from "node:assert/strict";
import test from "node:test";
import {
  buildEnergyBaselines,
  describeCorrelation,
  formatAnalysisDeviceId,
  formatEd2p,
  formatEdp,
  formatEdsParam,
  formatEnergyJoules,
  parseAnalysisSeriesKey,
} from "./analysis-format.ts";

test("series keys default a missing device to system", () => {
  assert.deepEqual(parseAnalysisSeriesKey("METRIC_TYPE_CPU_POWER_PACKAGE@cpu:s0"), {
    metricType: "METRIC_TYPE_CPU_POWER_PACKAGE",
    deviceId: "cpu:s0",
  });
  assert.deepEqual(parseAnalysisSeriesKey("bare"), { metricType: "bare", deviceId: "system" });
  assert.deepEqual(parseAnalysisSeriesKey("metric@"), { metricType: "metric", deviceId: "system" });
});

test("device ids from each collector format stay readable", () => {
  assert.deepEqual(
    {
      system: formatAnalysisDeviceId("system"),
      cpuSlash: formatAnalysisDeviceId("cpu=s1/3"),
      cpuDash: formatAnalysisDeviceId("cpu:s1-c3"),
      cpuSocket: formatAnalysisDeviceId("cpu:s2"),
      gpuEq: formatAnalysisDeviceId("gpu=0000:01:00.0"),
      gpuColon: formatAnalysisDeviceId("gpu:0"),
      netEq: formatAnalysisDeviceId("net_ifindex=2"),
      netColon: formatAnalysisDeviceId("net:ifindex4"),
      disk: formatAnalysisDeviceId("disk:8:1"),
      unknown: formatAnalysisDeviceId("other"),
    },
    {
      system: undefined,
      cpuSlash: "CPU 1:3",
      cpuDash: "CPU 1:3",
      cpuSocket: "CPU 2",
      gpuEq: "GPU 0000:01:00.0",
      gpuColon: "GPU 0",
      netEq: "if2",
      netColon: "if4",
      disk: "Disk 8:1",
      unknown: "other",
    },
  );
});

test("correlation buckets change on the 0.2, 0.4, and 0.7 boundaries", () => {
  assert.deepEqual(describeCorrelation(0.7), { label: "Strong positive", variant: "default" });
  assert.deepEqual(describeCorrelation(-0.7), { label: "Strong negative", variant: "default" });
  assert.deepEqual(describeCorrelation(0.4), { label: "Moderate positive", variant: "secondary" });
  assert.deepEqual(describeCorrelation(0.2), { label: "Weak positive", variant: "outline" });
  assert.equal(describeCorrelation(0.19).label, "Negligible");
});

test("energy baselines drop a non-positive energy or duration", () => {
  assert.deepEqual(
    buildEnergyBaselines([
      {
        metric_type: "METRIC_TYPE_CPU_POWER_PACKAGE",
        device_id: "cpu:s0",
        energy_j: 10,
        duration_sec: 2,
      },
      {
        metric_type: "METRIC_TYPE_CPU_POWER_PACKAGE",
        device_id: "cpu:s1",
        energy_j: 0,
        duration_sec: 2,
      },
      { metric_type: "METRIC_TYPE_GPU_POWER", device_id: "gpu=0", energy_j: 5, duration_sec: 0 },
    ]),
    {
      "METRIC_TYPE_CPU_POWER_PACKAGE@cpu:s0": { energy_j: 10, duration_sec: 2 },
    },
  );
});

test("energy units step at 1000 and reject non-finite values", () => {
  assert.equal(formatEnergyJoules(Number.NaN), "—");
  assert.match(formatEnergyJoules(999), /J$/);
  assert.doesNotMatch(formatEnergyJoules(999), /kJ/);
  assert.match(formatEnergyJoules(1000), /kJ$/);
  assert.match(formatEdp(1000), /kJ·s$/);
  assert.match(formatEd2p(1000), /kJ·s²$/);
  assert.match(formatEdsParam(0.001, "J⁻¹"), /e-3 J⁻¹/);
  assert.doesNotMatch(formatEdsParam(1.5, "J⁻¹"), /e/);
});
