import type { AgentSeriesKey } from "@/api/client";
import {
  formatDbDeviceId,
  getMetricMeta,
  historicalAnalysisSeriesKey,
  historicalSeriesKey,
} from "@/lib/metrics";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import type { LiveSeries } from "@/stores/metrics-store";

/** Timescale `device_id`, or `"system"` when the sample has no device. */
export function historicalDeviceId(deviceId?: string | null): string {
  return deviceId && deviceId !== "" ? deviceId : "system";
}

/** Build a detail/compare series stub from a stored `(metric_type, device_id)` key. */
export function liveSeriesFromDbKey(series: AgentSeriesKey, last = Number.NaN): LiveSeries {
  const type = series.metric_type as MetricType;
  const meta = getMetricMeta(type);
  const rawDeviceId = series.device_id ?? null;
  return {
    key: historicalSeriesKey(type, rawDeviceId),
    analysisKey: historicalAnalysisSeriesKey(type, rawDeviceId),
    type,
    category: meta.category,
    label: meta.label,
    deviceLabel: formatDbDeviceId(rawDeviceId),
    deviceId: historicalDeviceId(rawDeviceId),
    times: [],
    values: [],
    last,
  };
}

/** Deduplicate stored series keys into dashboard series stubs. */
export function uniqueLiveSeriesFromDbKeys(series: readonly AgentSeriesKey[]): LiveSeries[] {
  const seen = new Map<string, LiveSeries>();
  for (const item of series) {
    const next = liveSeriesFromDbKey(item);
    if (!seen.has(next.key)) seen.set(next.key, next);
  }
  return [...seen.values()];
}
