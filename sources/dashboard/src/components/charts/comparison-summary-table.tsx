import { Badge } from "@/components/ui/badge";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import { deltaTone, type SeriesSummaryRow } from "@/lib/compare";
import { formatMetricValue } from "@/lib/metrics";
import { cn } from "@/lib/utils";

const DELTA_BADGE = {
  good: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  neutral: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  bad: "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
} as const;

function fmtMetric(type: MetricType, v: number) {
  const { value, unit } = formatMetricValue(type, v);
  return unit ? `${value} ${unit}` : value;
}

function fmtDuration(sec: number) {
  if (!Number.isFinite(sec) || sec <= 0) return "—";
  if (sec < 60) return `${sec.toFixed(0)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function DeltaBadge({ pct }: { pct: number | undefined }) {
  if (pct == null || !Number.isFinite(pct)) {
    return <span className="text-muted-foreground">—</span>;
  }
  const tone = deltaTone(pct);
  const sign = pct > 0 ? "+" : "";
  return (
    <Badge variant="outline" className={cn("tabular-nums", DELTA_BADGE[tone])}>
      {sign}
      {pct.toFixed(1)}%
    </Badge>
  );
}

interface ComparisonSummaryTableProps {
  rows: SeriesSummaryRow[];
  metricType: MetricType;
  /** Row index treated as baseline (no Δ column). */
  baselineIndex?: number;
}

export function ComparisonSummaryTable({
  rows,
  metricType,
  baselineIndex = 0,
}: ComparisonSummaryTableProps) {
  if (rows.length === 0) {
    return <p className="text-xs text-muted-foreground">No comparison data to summarize.</p>;
  }

  return (
    <div className="overflow-x-auto border border-border">
      <table className="w-full min-w-[640px] text-left text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/40 text-[10px] tracking-wide text-muted-foreground uppercase">
            <th className="px-3 py-2 font-medium">Series</th>
            <th className="px-3 py-2 font-medium">Samples</th>
            <th className="px-3 py-2 font-medium">Duration</th>
            <th className="px-3 py-2 font-medium">Mean</th>
            <th className="px-3 py-2 font-medium">Min</th>
            <th className="px-3 py-2 font-medium">Max</th>
            <th className="px-3 py-2 font-medium">Δ Mean</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.label} className="border-b border-border/60 last:border-0">
              <td className="px-3 py-2">
                <span className="inline-flex items-center gap-2">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: row.color }}
                    aria-hidden
                  />
                  <span className="font-medium">{row.label}</span>
                  {i === baselineIndex && (
                    <Badge variant="secondary" className="text-[10px]">
                      Baseline
                    </Badge>
                  )}
                </span>
              </td>
              <td className="px-3 py-2 tabular-nums">{row.samples}</td>
              <td className="px-3 py-2 tabular-nums">{fmtDuration(row.durationSec)}</td>
              <td className="px-3 py-2 tabular-nums">{fmtMetric(metricType, row.mean)}</td>
              <td className="px-3 py-2 tabular-nums">{fmtMetric(metricType, row.min)}</td>
              <td className="px-3 py-2 tabular-nums">{fmtMetric(metricType, row.max)}</td>
              <td className="px-3 py-2">
                {i === baselineIndex ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <DeltaBadge pct={row.deltaMeanPct} />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
