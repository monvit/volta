import assert from "node:assert/strict";
import test from "node:test";
import { GPU_METRIC_TYPE, groupGpuByMetric, groupGpuSeries } from "./gpu-groups.ts";

function makeSeries(type, label, deviceId) {
  return {
    key: `${type}::${deviceId}`,
    type,
    label,
    deviceId,
  };
}

test("groupGpuSeries sorts GPUs by PCI address and metrics in monitoring order", () => {
  const input = [
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:81:00.0"),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:81:00.0"),
    makeSeries(GPU_METRIC_TYPE.VRAM_USED, "VRAM Used", "gpu:0000:01:00.0"),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:01:00.0"),
    makeSeries(GPU_METRIC_TYPE.UTILIZATION, "Utilization", "gpu:0000:01:00.0"),
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:01:00.0"),
  ];

  const groups = groupGpuSeries(input);
  assert.equal(groups.length, 2);

  assert.equal(groups[0].index, 0);
  assert.equal(groups[0].label, "GPU 0");
  assert.equal(groups[0].pciAddress, "0000:01:00.0");
  assert.deepEqual(
    groups[0].series.map((s) => s.type),
    [
      GPU_METRIC_TYPE.POWER,
      GPU_METRIC_TYPE.UTILIZATION,
      GPU_METRIC_TYPE.TEMPERATURE,
      GPU_METRIC_TYPE.VRAM_USED,
    ],
  );

  assert.equal(groups[1].index, 1);
  assert.equal(groups[1].label, "GPU 1");
  assert.equal(groups[1].pciAddress, "0000:81:00.0");
  assert.notEqual(groups[0].color, groups[1].color);
});

test("groupGpuByMetric pivots device groups into metric buckets in canonical and GPU order", () => {
  const groups = groupGpuSeries([
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:01:00.0"),
    makeSeries(GPU_METRIC_TYPE.POWER, "Power", "gpu:0000:02:00.0"),
    makeSeries(GPU_METRIC_TYPE.TEMPERATURE, "Temperature", "gpu:0000:02:00.0"),
  ]);

  const byMetric = groupGpuByMetric(groups);
  assert.deepEqual(
    byMetric.map((m) => m.label),
    ["Power", "Temperature"],
  );
  assert.deepEqual(
    byMetric[0].items.map((i) => i.gpu.label),
    ["GPU 1"],
  );
  assert.deepEqual(
    byMetric[1].items.map((i) => i.gpu.label),
    ["GPU 0", "GPU 1"],
  );
});
