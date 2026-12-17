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

const GPU_METRIC_ORDER: readonly number[] = [
  GPU_METRIC_TYPE.POWER,
  GPU_METRIC_TYPE.UTILIZATION,
  GPU_METRIC_TYPE.TEMPERATURE,
  GPU_METRIC_TYPE.VRAM_USED,
  GPU_METRIC_TYPE.SHARED_MEMORY_UTILIZATION,
  GPU_METRIC_TYPE.CLOCK_SPEED,
  GPU_METRIC_TYPE.PCIE_BANDWIDTH,
  GPU_METRIC_TYPE.COMPUTE_UNIT_UTILIZATION,
  GPU_METRIC_TYPE.REGISTER_UTILIZATION,
];

const SUMMARY_FIELD: Partial<Record<number, keyof GpuDeviceSummary>> = {
  [GPU_METRIC_TYPE.POWER]: "powerW",
  [GPU_METRIC_TYPE.UTILIZATION]: "utilizationPct",
  [GPU_METRIC_TYPE.TEMPERATURE]: "tempC",
  [GPU_METRIC_TYPE.VRAM_USED]: "vramUsedBytes",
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
  return /^gpu[:=](.+)$/.exec(deviceId)?.[1];
}

export function formatGpuTitle(gpu: { label: string; pciAddress?: string }): string {
  return gpu.pciAddress ? `${gpu.label} (${gpu.pciAddress})` : gpu.label;
}

function compareGpuMetrics(
  a: { type: number; label: string },
  b: { type: number; label: string },
): number {
  const rank = (type: number) => {
    const idx = GPU_METRIC_ORDER.indexOf(type);
    return idx === -1 ? 100 : idx;
  };
  return rank(a.type) - rank(b.type) || a.label.localeCompare(b.label);
}

/** Group GPU series deterministically by device ID (PCI address order). */
export function groupGpuSeries<T extends GpuSeriesLike>(series: readonly T[]): GpuDeviceGroup<T>[] {
  const byDevice = new Map<string, T[]>();
  for (const item of series) {
    const id = item.deviceId || "system";
    const list = byDevice.get(id);
    if (list) list.push(item);
    else byDevice.set(id, [item]);
  }

  return [...byDevice.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([deviceId, list], index) => {
      const items = list.sort(compareGpuMetrics);
      const summary: GpuDeviceSummary = {};
      for (const item of items) {
        const field = SUMMARY_FIELD[item.type];
        if (field && Number.isFinite(item.last)) summary[field] = item.last;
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

/** Index GPU device groups by device ID from a mixed collection of series. */
export function indexGpuGroups<T extends GpuSeriesLike & { category?: string }>(
  series: Iterable<T>,
): Map<string, GpuDeviceGroup<T>> {
  const gpuSeries = [...series].filter((s) => s.category === "gpu");
  return new Map(groupGpuSeries(gpuSeries).map((g) => [g.deviceId, g]));
}

/** Compute cross-GPU aggregate metrics (total power/VRAM, mean util, peak temp). */
export function summarizeGpuGroups<T extends GpuSeriesLike>(
  groups: readonly GpuDeviceGroup<T>[],
): GpuAggregateSummary {
  const collect = (field: keyof GpuDeviceSummary) =>
    groups.map((g) => g.summary[field]).filter((v): v is number => v != null);
  const sum = (vs: number[]) => (vs.length ? vs.reduce((a, b) => a + b, 0) : undefined);

  const util = collect("utilizationPct");
  const temp = collect("tempC");

  return {
    gpuCount: groups.length,
    totalPowerW: sum(collect("powerW")),
    avgUtilizationPct: util.length ? sum(util)! / util.length : undefined,
    maxTempC: temp.length ? Math.max(...temp) : undefined,
    totalVramUsedBytes: sum(collect("vramUsedBytes")),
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

  return [...byType.values()].sort(compareGpuMetrics);
}
