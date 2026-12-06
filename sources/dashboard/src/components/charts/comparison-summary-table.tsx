import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import { deltaTone, type SeriesSummaryRow } from "@/lib/compare";
import { formatMetricValue } from "@/lib/metrics";
import { cn } from "@/lib/utils";

const DELTA_BADGE = {
  good: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  bad: "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
} as const;

const headClass = "h-auto px-3 py-2 text-[10px] tracking-wide text-muted-foreground uppercase";
const cellClass = "px-3 py-2 whitespace-normal";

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
    <Badge
      variant={tone === "neutral" ? "warning" : "outline"}
      className={cn("tabular-nums", tone === "neutral" ? undefined : DELTA_BADGE[tone])}
    >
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
    <div className="border border-border">
      <Table className="min-w-[640px]">
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className={headClass}>Series</TableHead>
            <TableHead className={headClass}>Samples</TableHead>
            <TableHead className={headClass}>Duration</TableHead>
            <TableHead className={headClass}>Mean</TableHead>
            <TableHead className={headClass}>Min</TableHead>
            <TableHead className={headClass}>Max</TableHead>
            <TableHead className={headClass}>Δ Mean</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            <TableRow key={row.label}>
              <TableCell className={cellClass}>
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
              </TableCell>
              <TableCell className={cn(cellClass, "tabular-nums")}>{row.samples}</TableCell>
              <TableCell className={cn(cellClass, "tabular-nums")}>
                {fmtDuration(row.durationSec)}
              </TableCell>
              <TableCell className={cn(cellClass, "tabular-nums")}>
                {fmtMetric(metricType, row.mean)}
              </TableCell>
              <TableCell className={cn(cellClass, "tabular-nums")}>
                {fmtMetric(metricType, row.min)}
              </TableCell>
              <TableCell className={cn(cellClass, "tabular-nums")}>
                {fmtMetric(metricType, row.max)}
              </TableCell>
              <TableCell className={cellClass}>
                {i === baselineIndex ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <DeltaBadge pct={row.deltaMeanPct} />
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
