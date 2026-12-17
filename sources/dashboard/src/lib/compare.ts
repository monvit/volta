import { MetricType } from "@/proto/gen/types/metric_pb";

/** Distinct stroke colors for overlaid comparison series (multi-agent / multi-GPU). */
export const COMPARISON_COLORS = [
  "#60a5fa", // blue-400
  "#f472b6", // pink-400
  "#34d399", // emerald-400
  "#fbbf24", // amber-400
  "#a78bfa", // violet-400
  "#38bdf8", // sky-400
  "#fb7185", // rose-400
  "#2dd4bf", // teal-400
] as const;

export interface RawPoint {
  tMs: number;
  value: number;
}

export interface AlignedComparison {
  x: number[];
  /** One Y column per series; `null` where a series has no sample at that X. */
  ys: (number | null)[][];
}

/** Merge multiple series onto a sorted union of X coordinates. */
export function alignOnX(series: { xs: number[]; ys: number[] }[]): AlignedComparison {
  const xSet = new Set<number>();
  for (const s of series) {
    for (const x of s.xs) xSet.add(x);
  }
  const x = [...xSet].sort((a, b) => a - b);
  const ys = series.map((s) => {
    const map = new Map(s.xs.map((xi, i) => [xi, s.ys[i]] as const));
    return x.map((xi) => map.get(xi) ?? null);
  });
  return { x, ys };
}

/** Map absolute epoch-ms samples to elapsed seconds from the window start. */
export function toRelativeElapsed(points: RawPoint[], windowStartMs: number) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of points) {
    xs.push((p.tMs - windowStartMs) / 1000);
    ys.push(p.value);
  }
  return { xs, ys };
}

/** Human-readable relative elapsed axis label (e.g. `0s`, `30s`, `2m 10s`). */
export function formatRelativeElapsed(sec: number) {
  if (!Number.isFinite(sec)) return "—";
  const total = Math.max(0, Math.round(sec));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm > 0 ? `${h}h ${rm}m` : `${h}h`;
}

export type DeltaTone = "good" | "neutral" | "bad";

/** Lower mean versus the baseline reads as an improvement. */
export function deltaTone(pct: number | undefined): DeltaTone {
  if (pct == null || !Number.isFinite(pct)) return "neutral";
  if (pct <= -2) return "good";
  if (pct >= 5) return "bad";
  return "neutral";
}

export const COMMON_COMPARE_METRICS: MetricType[] = [
  MetricType.CPU_POWER_PACKAGE,
  MetricType.CPU_UTILIZATION,
  MetricType.GPU_POWER,
  MetricType.GPU_TEMPERATURE,
  MetricType.GPU_UTILIZATION,
  MetricType.RAM_USED,
];

export function parseMetricPoints(points: { ts: string; value: number }[]): RawPoint[] {
  return points
    .map((p) => ({ tMs: Date.parse(p.ts), value: p.value }))
    .filter((p) => Number.isFinite(p.tMs) && Number.isFinite(p.value))
    .sort((a, b) => a.tMs - b.tMs);
}

export function toDatetimeLocalValue(ms: number) {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(local: string) {
  const ms = new Date(local).getTime();
  return Number.isFinite(ms) ? ms : Number.NaN;
}

export function toRFC3339(ms: number) {
  return new Date(ms).toISOString();
}
