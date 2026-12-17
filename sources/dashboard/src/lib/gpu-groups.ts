/** Distinct accent colors per GPU index; index 0 matches the default GPU violet. */
export const GPU_ACCENT_COLORS = [
  "#a78bfa", // violet-400
  "#38bdf8", // sky-400
  "#fb7185", // rose-400
  "#2dd4bf", // teal-400
  "#f59e0b", // amber-500
  "#818cf8", // indigo-400
  "#e879f9", // fuchsia-400
  "#4ade80", // green-400
] as const;

export const GPU_METRIC_TYPE = {
  POWER: 200,
  CLOCK_SPEED: 201,
  UTILIZATION: 202,
  TEMPERATURE: 203,
  VRAM_USED: 204,
  PCIE_BANDWIDTH: 205,
  COMPUTE_UNIT_UTILIZATION: 206,
  SHARED_MEMORY_UTILIZATION: 207,
  REGISTER_UTILIZATION: 208,
} as const;

const GPU_METRIC_ORDER: Record<number, number> = {
  [GPU_METRIC_TYPE.POWER]: 0,
  [GPU_METRIC_TYPE.UTILIZATION]: 1,
  [GPU_METRIC_TYPE.TEMPERATURE]: 2,
  [GPU_METRIC_TYPE.VRAM_USED]: 3,
  [GPU_METRIC_TYPE.SHARED_MEMORY_UTILIZATION]: 4,
  [GPU_METRIC_TYPE.CLOCK_SPEED]: 5,
  [GPU_METRIC_TYPE.PCIE_BANDWIDTH]: 6,
  [GPU_METRIC_TYPE.COMPUTE_UNIT_UTILIZATION]: 7,
  [GPU_METRIC_TYPE.REGISTER_UTILIZATION]: 8,
};

export interface GpuSeriesLike {
  key: string;
  type: number;
  label: string;
  deviceId: string;
  deviceLabel?: string;
  last: number;
}

export interface GpuDeviceSummary {
  powerW?: number;
  utilizationPct?: number;
  tempC?: number;
  vramUsedBytes?: number;
}

export interface GpuDeviceGroup<T extends GpuSeriesLike> {
  index: number;
  label: string;
  deviceId: string;
  pciAddress?: string;
  color: string;
  series: T[];
  summary: GpuDeviceSummary;
}

export interface GpuAggregateSummary {
  gpuCount: number;
  totalPowerW?: number;
  avgUtilizationPct?: number;
  maxTempC?: number;
  totalVramUsedBytes?: number;
}

export interface GpuMetricGroup<T extends GpuSeriesLike> {
  type: number;
  label: string;
  items: { gpu: GpuDeviceGroup<T>; series: T }[];
}

export function gpuAccentColor(index: number): string {
  const safe = Math.max(0, Math.trunc(index));
  return GPU_ACCENT_COLORS[safe % GPU_ACCENT_COLORS.length];
}

export function extractGpuPciAddress(deviceId: string): string | undefined {
  const match = /^gpu[:=](.+)$/.exec(deviceId);
  return match?.[1];
}

function gpuMetricRank(type: number): number {
  return GPU_METRIC_ORDER[type] ?? 100;
}

function finiteOrUndefined(value: number | undefined): number | undefined {
  return value != null && Number.isFinite(value) ? value : undefined;
}

/** Group GPU series deterministically by device ID (PCI address order). */
export function groupGpuSeries<T extends GpuSeriesLike>(
  series: readonly T[],
): GpuDeviceGroup<T>[] {
  const byDevice = new Map<string, T[]>();
  for (const item of series) {
    const id = item.deviceId || "system";
    const list = byDevice.get(id) ?? [];
    list.push(item);
    byDevice.set(id, list);
  }

  const deviceIds = [...byDevice.keys()].sort((a, b) => a.localeCompare(b));

  return deviceIds.map((deviceId, index) => {
    const items = (byDevice.get(deviceId) ?? []).slice().sort((a, b) => {
      const rankDiff = gpuMetricRank(a.type) - gpuMetricRank(b.type);
      return rankDiff !== 0 ? rankDiff : a.label.localeCompare(b.label);
    });

    const summary: GpuDeviceSummary = {};
    for (const item of items) {
      const value = finiteOrUndefined(item.last);
      if (value == null) continue;
      if (item.type === GPU_METRIC_TYPE.POWER) summary.powerW = value;
      else if (item.type === GPU_METRIC_TYPE.UTILIZATION) summary.utilizationPct = value;
      else if (item.type === GPU_METRIC_TYPE.TEMPERATURE) summary.tempC = value;
      else if (item.type === GPU_METRIC_TYPE.VRAM_USED) summary.vramUsedBytes = value;
    }

    return {
      index,
      label: `GPU ${index}`,
      deviceId,
      pciAddress: extractGpuPciAddress(deviceId),
      color: gpuAccentColor(index),
      series: items,
      summary,
    };
  });
}

/** Compute cross-GPU aggregate metrics (total power/VRAM, mean util, peak temp). */
export function summarizeGpuGroups<T extends GpuSeriesLike>(
  groups: readonly GpuDeviceGroup<T>[],
): GpuAggregateSummary {
  let powerSum = 0;
  let powerCount = 0;
  let utilSum = 0;
  let utilCount = 0;
  let maxTemp = Number.NEGATIVE_INFINITY;
  let tempCount = 0;
  let vramSum = 0;
  let vramCount = 0;

  for (const gpu of groups) {
    if (gpu.summary.powerW != null) {
      powerSum += gpu.summary.powerW;
      powerCount++;
    }
    if (gpu.summary.utilizationPct != null) {
      utilSum += gpu.summary.utilizationPct;
      utilCount++;
    }
    if (gpu.summary.tempC != null) {
      if (gpu.summary.tempC > maxTemp) maxTemp = gpu.summary.tempC;
      tempCount++;
    }
    if (gpu.summary.vramUsedBytes != null) {
      vramSum += gpu.summary.vramUsedBytes;
      vramCount++;
    }
  }

  return {
    gpuCount: groups.length,
    totalPowerW: powerCount > 0 ? powerSum : undefined,
    avgUtilizationPct: utilCount > 0 ? utilSum / utilCount : undefined,
    maxTempC: tempCount > 0 ? maxTemp : undefined,
    totalVramUsedBytes: vramCount > 0 ? vramSum : undefined,
  };
}

/** Pivot GPU device groups into per-metric groups for side-by-side comparison. */
export function groupGpuByMetric<T extends GpuSeriesLike>(
  groups: readonly GpuDeviceGroup<T>[],
): GpuMetricGroup<T>[] {
  const byType = new Map<number, GpuMetricGroup<T>>();

  for (const gpu of groups) {
    for (const s of gpu.series) {
      let bucket = byType.get(s.type);
      if (!bucket) {
        bucket = { type: s.type, label: s.label, items: [] };
        byType.set(s.type, bucket);
      }
      bucket.items.push({ gpu, series: s });
    }
  }

  return [...byType.values()].sort((a, b) => {
    const rankDiff = gpuMetricRank(a.type) - gpuMetricRank(b.type);
    return rankDiff !== 0 ? rankDiff : a.label.localeCompare(b.label);
  });
}
