import assert from "node:assert/strict";
import test from "node:test";
import {
  extractGpuPciAddress,
  GPU_ACCENT_COLORS,
  GPU_METRIC_TYPE,
  gpuAccentColor,
  groupGpuByMetric,
  groupGpuSeries,
  summarizeGpuGroups,
} from "./gpu-groups.ts";

function makeSeries(type, label, deviceId, last) {
  return {
    key: `${type}::${deviceId}`,
    type,
    label,
    deviceId,
    deviceLabel: `GPU ${extractGpuPciAddress(deviceId) ?? deviceId}`,
    last,
  };
}

test("extractGpuPciAddress handles both database colon and CSV equals formats", () => {
  assert.equal(extractGpuPciAddress("gpu:0000:01:00.0"), "0000:01:00.0");
  assert.equal(extractGpuPciAddress("gpu=0000:81:00.1"), "0000:81:00.1");
  assert.equal(extractGpuPciAddress("system"), undefined);
});

test("groupGpuSeries sorts GPUs by PCI address and metrics in monitoring order", () => {
  const input = [
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:81:00.0", 72),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:81:00.0", 290),
    makeSeries(GPU_METRIC_TYPE.VRAM_USED, "VRAM Used", "gpu:0000:01:00.0", 12_000_000_000),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:01:00.0", 210),
    makeSeries(GPU_METRIC_TYPE.UTILIZATION, "Utilization", "gpu:0000:01:00.0", 90),
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:01:00.0", 65),
  ];

  const groups = groupGpuSeries(input);
  assert.equal(groups.length, 2);

  assert.equal(groups[0].index, 0);
  assert.equal(groups[0].label, "GPU 0");
  assert.equal(groups[0].pciAddress, "0000:01:00.0");
  assert.equal(groups[0].color, GPU_ACCENT_COLORS[0]);
  assert.deepEqual(
    groups[0].series.map((s) => s.type),
    [
      GPU_METRIC_TYPE.POWER,
      GPU_METRIC_TYPE.UTILIZATION,
      GPU_METRIC_TYPE.TEMPERATURE,
      GPU_METRIC_TYPE.VRAM_USED,
    ],
  );
  assert.deepEqual(groups[0].summary, {
    powerW: 210,
    utilizationPct: 90,
    tempC: 65,
    vramUsedBytes: 12_000_000_000,
  });

  assert.equal(groups[1].index, 1);
  assert.equal(groups[1].label, "GPU 1");
  assert.equal(groups[1].pciAddress, "0000:81:00.0");
  assert.equal(groups[1].color, GPU_ACCENT_COLORS[1]);
});

test("summarizeGpuGroups computes total power, total VRAM, avg utilization, and peak temp", () => {
  const groups = groupGpuSeries([
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:01:00.0", 200),
    makeSeries(GPU_METRIC_TYPE.UTILIZATION, "Utilization", "gpu:0000:01:00.0", 80),
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:01:00.0", 64),
    makeSeries(GPU_METRIC_TYPE.VRAM_USED, "VRAM Used", "gpu:0000:01:00.0", 10_000),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:02:00.0", 300),
    makeSeries(GPU_METRIC_TYPE.UTILIZATION, "Utilization", "gpu:0000:02:00.0", 60),
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:02:00.0", 78),
    makeSeries(GPU_METRIC_TYPE.VRAM_USED, "VRAM Used", "gpu:0000:02:00.0", 25_000),
  ]);

  assert.deepEqual(summarizeGpuGroups(groups), {
    gpuCount: 2,
    totalPowerW: 500,
    avgUtilizationPct: 70,
    maxTempC: 78,
    totalVramUsedBytes: 35_000,
  });
});

test("groupGpuByMetric pivots device groups into metric buckets preserving GPU order", () => {
  const groups = groupGpuSeries([
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:01:00.0", 64),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:01:00.0", 200),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:02:00.0", 260),
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:02:00.0", 71),
  ]);

  const byMetric = groupGpuByMetric(groups);
  assert.deepEqual(
    byMetric.map((m) => m.label),
    ["Power", "Temperature"],
  );
  assert.deepEqual(
    byMetric[0].items.map((i) => i.gpu.label),
    ["GPU 0", "GPU 1"],
  );
});

test("gpuAccentColor wraps safely for large GPU counts", () => {
  assert.equal(gpuAccentColor(0), GPU_ACCENT_COLORS[0]);
  assert.equal(gpuAccentColor(GPU_ACCENT_COLORS.length), GPU_ACCENT_COLORS[0]);
  assert.equal(gpuAccentColor(-1), GPU_ACCENT_COLORS[0]);
});
