export const WINDOW_MS = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "6h": 6 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
} as const;

export interface TimeRange {
  from: number;
  to: number;
}

export type MultiWindowPreset = "15m" | "1h" | "6h" | "custom";

export function windowRangeMs(durationMs: number, endMs: number): TimeRange {
  return { from: endMs - durationMs, to: endMs };
}

/** Two back-to-back windows of `durationMs`, ending at `nowMs`. */
export function presetTimeShift(durationMs: number, nowMs: number) {
  const b = windowRangeMs(durationMs, nowMs);
  return { a: windowRangeMs(durationMs, b.from), b };
}

/** Today-so-far against the same elapsed span yesterday. A day that just started uses a 24h shift. */
export function presetTodayVsYesterday(nowMs: number) {
  const now = new Date(nowMs);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const elapsedMs = nowMs - todayStart;
  if (elapsedMs < 60_000) return presetTimeShift(WINDOW_MS["24h"], nowMs);
  const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  return {
    a: { from: yesterdayStart, to: yesterdayStart + elapsedMs },
    b: { from: todayStart, to: nowMs },
  };
}

export function finiteRange(from: number, to: number): TimeRange | null {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  return { from, to };
}

export function multiWindowFromPreset(
  preset: MultiWindowPreset,
  custom: TimeRange | null,
  nowMs: number,
): TimeRange | null {
  if (preset === "custom") return custom;
  return windowRangeMs(WINDOW_MS[preset], nowMs);
}

export function analysisReportFilename(label: string) {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "analysis";
  return `volta-${slug}-report.pdf`;
}

interface MeanStats {
  metric_type: string;
  device_id: string;
  mean: number;
  delta_mean_pct?: number | null;
}

/** Compare every run's series mean with run 0. Run 0 is 0%. Unknown or zero baselines are null. */
export function attachDeltaAgainstBaseline<R extends { result: { series: MeanStats[] } }>(
  runs: R[],
): R[] {
  const baselineSeries = runs[0]?.result.series ?? [];
  const baselineByKey = new Map(
    baselineSeries.map((s) => [`${s.metric_type}@${s.device_id}`, s.mean]),
  );
  const fallbackBaselineMean = baselineSeries[0]?.mean;

  return runs.map((run, index) => ({
    ...run,
    result: {
      ...run.result,
      series: run.result.series.map((stats) => {
        if (index === 0) return { ...stats, delta_mean_pct: 0 };
        const refMean =
          baselineByKey.get(`${stats.metric_type}@${stats.device_id}`) ?? fallbackBaselineMean;
        return {
          ...stats,
          delta_mean_pct:
            refMean == null || refMean === 0
              ? null
              : ((stats.mean - refMean) / Math.abs(refMean)) * 100,
        };
      }),
    },
  }));
}

export interface EnergyBaselineRef {
  energy_j: number;
  duration_sec: number;
}

export interface ComparePayload {
  from: string;
  to: string;
  metric_types: number[];
  device_id?: string;
  bucket_seconds: number;
  sigma: number;
  min_points: number;
  sma_period: number;
  ema_period: number;
  eds_k?: number;
  energy_baselines?: Record<string, EnergyBaselineRef>;
  pairs: [string, string][];
}

export interface DevicePointGroup {
  deviceId: string;
  points: { tMs: number; value: number }[];
}

/** Split historical metric points by device_id so multi-GPU/multi-device points never collide on one line. */
export function groupMetricPointsByDevice(
  points: readonly { ts: string; value: number; device_id?: string | null }[],
): DevicePointGroup[] {
  const byDevice = new Map<string, { tMs: number; value: number }[]>();
  for (const p of points) {
    const tMs = Date.parse(p.ts);
    if (!Number.isFinite(tMs) || !Number.isFinite(p.value)) continue;
    const deviceId = (p.device_id ?? "").trim() || "system";
    const list = byDevice.get(deviceId) ?? [];
    list.push({ tMs, value: p.value });
    byDevice.set(deviceId, list);
  }
  return [...byDevice.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([deviceId, pts]) => ({
      deviceId,
      points: pts.sort((a, b) => a.tMs - b.tMs),
    }));
}

export function buildComparePayload(
  fromMs: number,
  toMs: number,
  metricType: number,
  sigma: number,
  edsK?: number,
  energyBaselines?: Record<string, EnergyBaselineRef>,
  deviceId?: string,
): ComparePayload {
  return {
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    metric_types: [metricType],
    device_id: deviceId || undefined,
    bucket_seconds: 60,
    sigma,
    min_points: 8,
    sma_period: 10,
    ema_period: 10,
    eds_k: edsK,
    energy_baselines:
      energyBaselines && Object.keys(energyBaselines).length > 0 ? energyBaselines : undefined,
    pairs: [],
  };
}

/**
 * Window A always carries `edsK`. Window B carries it, plus baselines, only when a baseline exists.
 * An empty baseline map drops both so the comparison is not scored against a missing reference.
 */
export function comparisonPayload(
  fromMs: number,
  toMs: number,
  metricType: number,
  sigma: number,
  role: "baseline" | "comparison",
  edsK?: number,
  baselines?: Record<string, EnergyBaselineRef>,
  deviceId?: string,
): ComparePayload {
  if (role === "baseline") {
    return buildComparePayload(fromMs, toMs, metricType, sigma, edsK, undefined, deviceId);
  }
  const hasBaselines = baselines != null && Object.keys(baselines).length > 0;
  return buildComparePayload(
    fromMs,
    toMs,
    metricType,
    sigma,
    hasBaselines ? edsK : undefined,
    hasBaselines ? baselines : undefined,
    deviceId,
  );
}
