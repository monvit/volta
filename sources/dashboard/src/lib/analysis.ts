import { formatAnalysisDeviceId, parseAnalysisSeriesKey } from "@/lib/analysis-format";
import { formatClockTime, formatNumber } from "@/lib/format";
import { CATEGORIES, getMetricMeta, type MetricCategory } from "@/lib/metrics";
import { MetricType } from "@/proto/gen/types/metric_pb";

export {
  buildEnergyBaselines,
  describeCorrelation,
  formatAnalysisDeviceId,
  formatEd2p,
  formatEdp,
  formatEdsParam,
  formatEnergyJoules,
  parseAnalysisSeriesKey,
} from "@/lib/analysis-format";

export function downloadAnalysisReport(blob: Blob, filename = "volta-report.pdf") {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export interface EnergyBaseline {
  energy_j: number;
  duration_sec: number;
}

export interface AnalysisRequestPayload {
  from: string;
  to: string;
  metric_types: number[];
  device_id?: string;
  bucket_seconds: number;
  sigma: number;
  sma_period: number;
  ema_period: number;
  min_points: number;
  baseline_key?: string;
  eds_k?: number;
  energy_baselines?: Record<string, EnergyBaseline>;
  pairs: [string, string][];
}

export interface SeriesStats {
  metric_type: string;
  device_id: string;
  count: number;
  first: number;
  last: number;
  min: number;
  max: number;
  mean: number;
  median: number;
  stddev: number;
  delta_mean_pct?: number | null;
}

export interface RollupPoint {
  bucket_ns: number;
  count: number;
  mean: number;
  min: number;
  max: number;
}

export interface Rollup {
  metric_type: string;
  device_id: string;
  bucket_seconds: number;
  points: RollupPoint[];
}

export interface Anomaly {
  metric_type: string;
  device_id: string;
  timestamp_ns: number;
  value: number;
  z_score: number;
}

export interface Correlation {
  x: string;
  y: string;
  pearson_r: number;
  n: number;
}

export interface Regression {
  x: string;
  y: string;
  slope: number;
  intercept: number;
  r_squared: number;
  n: number;
}

export interface EnergyDelayScore {
  metric_type: string;
  device_id: string;
  energy_j: number;
  duration_sec: number;
  mean_power_w: number;
  edp: number;
  ed2p: number;
  eds: number | null;
  alpha: number | null;
  beta: number | null;
}

export interface MovingAveragePoint {
  timestamp_ns: number;
  sma: number | null;
  ema: number;
}

export interface MovingAverageSeries {
  metric_type: string;
  device_id: string;
  points: MovingAveragePoint[];
}

export interface AnalysisResult {
  moving_averages: MovingAverageSeries[];
  source: "csv" | "database";
  generated_at: string;
  series: SeriesStats[];
  rollups: Rollup[];
  anomalies: Anomaly[];
  correlations: Correlation[];
  regressions: Regression[];
  energy_delays: EnergyDelayScore[];
  warnings: string[];
}

export function metricTypeFromName(metricTypeName: string): MetricType | undefined {
  const short = metricTypeName.replace(/^METRIC_TYPE_/, "");
  const value = MetricType[short as keyof typeof MetricType];
  return typeof value === "number" && value !== MetricType.UNSPECIFIED ? value : undefined;
}

export interface AnalysisSeriesDisplay {
  title: string;
  categoryLabel: string;
  category?: MetricCategory;
  deviceLabel?: string;
  metricType?: MetricType;
  formatValue: (value: number) => string;
}

export function describeAnalysisSeries(
  metricTypeName: string,
  deviceId: string,
): AnalysisSeriesDisplay {
  const metricType = metricTypeFromName(metricTypeName);
  const deviceLabel = formatAnalysisDeviceId(deviceId);

  if (metricType !== undefined) {
    const meta = getMetricMeta(metricType);
    const categoryMeta = CATEGORIES.find((c) => c.id === meta.category);
    return {
      title: meta.label,
      categoryLabel: categoryMeta?.label ?? meta.category.toUpperCase(),
      category: meta.category,
      deviceLabel,
      metricType,
      formatValue: (v: number) => {
        const { value, unit } = meta.format(v);
        return unit ? `${value} ${unit}` : value;
      },
    };
  }

  return {
    title: metricTypeName.replace(/^METRIC_TYPE_/, ""),
    categoryLabel: "Metric",
    deviceLabel,
    formatValue: (v: number) => formatNumber(v),
  };
}

export function describeAnalysisKey(key: string): AnalysisSeriesDisplay {
  const { metricType, deviceId } = parseAnalysisSeriesKey(key);
  return describeAnalysisSeries(metricType, deviceId);
}

export function formatAnalysisKeyLabel(key: string): string {
  const info = describeAnalysisKey(key);
  const base = `${info.categoryLabel} · ${info.title}`;
  return info.deviceLabel ? `${base} (${info.deviceLabel})` : base;
}

export function formatTimestampNs(ns: number): string {
  if (!Number.isFinite(ns)) return "—";
  return formatClockTime(Math.trunc(ns / 1_000_000));
}

const anomalyTimestampFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export function formatAnomalyTimestampNs(ns: number): string {
  if (!Number.isFinite(ns)) return "—";
  const date = new Date(Math.trunc(ns / 1_000_000));
  if (Number.isNaN(date.getTime())) return "—";
  return anomalyTimestampFormatter.format(date);
}

export function formatGeneratedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour12: false,
  }).format(date);
}
