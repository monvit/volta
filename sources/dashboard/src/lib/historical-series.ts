import type { AgentSeriesKey } from "@/api/client";
import {
  formatDbDeviceId,
  getMetricMeta,
  historicalAnalysisSeriesKey,
  historicalSeriesKey,
} from "@/lib/metrics";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import type { LiveSeries } from "@/stores/metrics-store";

/** Turn stored `(metric_type, device_id)` keys into dashboard series stubs. */
export function liveSeriesFromDbKeys(series: readonly AgentSeriesKey[]): LiveSeries[] {
  return series.map((item) => {
    const type = item.metric_type as MetricType;
    const meta = getMetricMeta(type);
    const deviceId = item.device_id ?? null;
    return {
      key: historicalSeriesKey(type, deviceId),
      analysisKey: historicalAnalysisSeriesKey(type, deviceId),
      type,
      category: meta.category,
      label: meta.label,
      deviceLabel: formatDbDeviceId(deviceId),
      deviceId: deviceId && deviceId !== "" ? deviceId : "system",
      times: [],
      values: [],
      last: Number.NaN,
    };
  });
}
