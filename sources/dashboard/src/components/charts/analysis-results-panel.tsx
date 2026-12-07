import { WarningCircleIcon } from "@phosphor-icons/react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  formatAnalysisDeviceId,
  formatAnalysisKeyLabel,
  formatAnomalyTimestampNs,
  formatEd2p,
  formatEdp,
  formatEdsParam,
  formatEnergyJoules,
  type AnalysisResult,
} from "@/lib/analysis";
import { deltaTone } from "@/lib/compare";
import { formatNumber } from "@/lib/format";
import { formatMetricValue } from "@/lib/metrics";
import { cn } from "@/lib/utils";
import type { MetricType } from "@/proto/gen/types/metric_pb";

export interface AnalysisRun {
  label: string;
  color: string;
  result: AnalysisResult;
}

interface AnalysisResultsPanelProps {
  runs: AnalysisRun[];
  metricType: MetricType;
  sigma: number;
  edsK?: number;
  showEds?: boolean;
}

const MAX_ANOMALY_ROWS = 200;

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

function DeltaBadge({ pct }: { pct: number | null | undefined }) {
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

export function AnalysisResultsPanel({
  runs,
  metricType,
  sigma,
  edsK,
  showEds = false,
}: AnalysisResultsPanelProps) {
  if (runs.length === 0) return null;

  const seriesRows = runs.flatMap((run, runIndex) =>
    run.result.series.map((stats) => ({
      runLabel: run.label,
      color: run.color,
      isBaseline: runIndex === 0,
      stats,
    })),
  );

  const uniqueDevices = new Set(seriesRows.map((row) => row.stats.device_id));
  const showDevice = uniqueDevices.size > 1;

  const energyRows = runs.flatMap((run, runIndex) =>
    run.result.energy_delays.map((score) => ({
      runLabel: run.label,
      color: run.color,
      isBaseline: runIndex === 0,
      score,
    })),
  );

  const hasEnergy = energyRows.length > 0;
  const hasEdsValues = showEds && energyRows.some((row) => row.score.eds != null);

  // Collect unique EDS (alpha, beta) parameter sets once for the header.
  const edsParamSummaries: { device?: string; alpha: number; beta: number }[] = [];
  if (hasEdsValues) {
    const seen = new Set<string>();
    for (const row of energyRows) {
      const { alpha, beta, device_id } = row.score;
      if (alpha == null || beta == null) continue;
      const key = `${device_id}:${alpha}:${beta}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edsParamSummaries.push({
        device: showDevice ? formatAnalysisDeviceId(device_id) : undefined,
        alpha,
        beta,
      });
    }
  }

  const allAnomalies = runs.flatMap((run) =>
    run.result.anomalies.map((anomaly) => ({
      runLabel: run.label,
      color: run.color,
      anomaly,
    })),
  );
  const visibleAnomalies = allAnomalies.slice(0, MAX_ANOMALY_ROWS);
  const hiddenAnomalies = allAnomalies.length - visibleAnomalies.length;

  const allWarnings = runs.flatMap((run) =>
    run.result.warnings.map((warning) => `${run.label}: ${warning}`),
  );

  if (
    seriesRows.length === 0 &&
    energyRows.length === 0 &&
    allAnomalies.length === 0 &&
    allWarnings.length === 0
  ) {
    return <p className="text-xs text-muted-foreground">Analysis produced no data.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      {allWarnings.length > 0 && (
        <Alert variant="warning">
          <WarningCircleIcon />
          <AlertTitle>Warnings</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1 pl-4">
              {allWarnings.map((warning, idx) => (
                <li key={`${warning}-${idx}`} className="list-disc">
                  {warning}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {seriesRows.length > 0 && (
        <CollapsibleSection
          title="General Statistics"
          badge={<Badge variant="secondary">{seriesRows.length} series</Badge>}
          defaultOpen
        >
          <div className="overflow-x-auto border border-border">
            <Table className="min-w-[680px]">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className={headClass}>Series</TableHead>
                  <TableHead className={headClass}>Samples</TableHead>
                  <TableHead className={headClass}>Mean</TableHead>
                  <TableHead className={headClass}>Median</TableHead>
                  <TableHead className={headClass}>Min</TableHead>
                  <TableHead className={headClass}>Max</TableHead>
                  <TableHead className={headClass}>Std Dev</TableHead>
                  <TableHead className={headClass}>Δ Mean</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {seriesRows.map((row, i) => {
                  const deviceLabel = showDevice
                    ? formatAnalysisDeviceId(row.stats.device_id)
                    : undefined;
                  return (
                    <TableRow
                      key={`${row.runLabel}-${row.stats.metric_type}@${row.stats.device_id}-${i}`}
                    >
                      <TableCell className={cellClass}>
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <span
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: row.color }}
                            aria-hidden
                          />
                          <span className="font-medium">{row.runLabel}</span>
                          {deviceLabel && (
                            <Badge variant="outline" className="text-[10px]">
                              {deviceLabel}
                            </Badge>
                          )}
                          {row.isBaseline && (
                            <Badge variant="secondary" className="text-[10px]">
                              Baseline
                            </Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {formatNumber(row.stats.count, 0)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {fmtMetric(metricType, row.stats.mean)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {fmtMetric(metricType, row.stats.median)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {fmtMetric(metricType, row.stats.min)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {fmtMetric(metricType, row.stats.max)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {fmtMetric(metricType, row.stats.stddev)}
                      </TableCell>
                      <TableCell className={cellClass}>
                        {row.isBaseline ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <DeltaBadge pct={row.stats.delta_mean_pct} />
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CollapsibleSection>
      )}

      {hasEnergy && (
        <CollapsibleSection
          title="Energy Analysis"
          badge={<Badge variant="secondary">{energyRows.length} series</Badge>}
          meta={
            hasEdsValues && edsK != null ? (
              <span>
                k = {edsK}
                {edsParamSummaries.length === 1 && (
                  <>
                    {" | "}α = {formatEdsParam(edsParamSummaries[0].alpha, "J⁻¹")}
                    {" | "}β = {formatEdsParam(edsParamSummaries[0].beta, "s⁻¹")}
                  </>
                )}
              </span>
            ) : undefined
          }
          defaultOpen
        >
          {hasEdsValues && edsParamSummaries.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <span className="tabular-nums">
                {edsParamSummaries
                  .map(
                    (p) =>
                      `${p.device ? `${p.device}: ` : ""}α = ${formatEdsParam(p.alpha, "J⁻¹")} | β = ${formatEdsParam(p.beta, "s⁻¹")}`,
                  )
                  .join(" | ")}
              </span>
            </div>
          )}
          <div className="overflow-x-auto border border-border">
            <Table className="min-w-[640px]">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className={headClass}>Series</TableHead>
                  <TableHead className={headClass}>Energy</TableHead>
                  <TableHead className={headClass}>Avg Power</TableHead>
                  <TableHead className={headClass}>EDP</TableHead>
                  <TableHead className={headClass}>ED²P</TableHead>
                  {showEds && <TableHead className={headClass}>EDS</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {energyRows.map((row, i) => {
                  const deviceLabel = showDevice
                    ? formatAnalysisDeviceId(row.score.device_id)
                    : undefined;
                  return (
                    <TableRow
                      key={`${row.runLabel}-${row.score.metric_type}@${row.score.device_id}-${i}`}
                    >
                      <TableCell className={cellClass}>
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <span
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: row.color }}
                            aria-hidden
                          />
                          <span className="font-medium">{row.runLabel}</span>
                          {deviceLabel && (
                            <Badge variant="outline" className="text-[10px]">
                              {deviceLabel}
                            </Badge>
                          )}
                          {row.isBaseline && (
                            <Badge variant="secondary" className="text-[10px]">
                              Baseline
                            </Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {formatEnergyJoules(row.score.energy_j)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {fmtMetric(metricType, row.score.mean_power_w)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {formatEdp(row.score.edp)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "tabular-nums")}>
                        {formatEd2p(row.score.ed2p)}
                      </TableCell>
                      {showEds && (
                        <TableCell className={cn(cellClass, "font-heading tabular-nums")}>
                          {row.score.eds == null ? "—" : formatNumber(row.score.eds, 3)}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CollapsibleSection>
      )}

      <CollapsibleSection
        title="Anomalies"
        badge={
          <Badge variant={allAnomalies.length > 0 ? "destructive" : "outline"}>
            {allAnomalies.length}
          </Badge>
        }
        meta={<span>z-score &gt; {formatNumber(sigma, 1)}σ</span>}
        defaultOpen
      >
        {allAnomalies.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No samples exceeded {formatNumber(sigma, 1)}σ in the selected windows.
          </p>
        ) : (
          <div className="max-h-72 overflow-auto border border-border">
            <Table className="min-w-[600px]">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className={headClass}>Series</TableHead>
                  <TableHead className={headClass}>Timestamp</TableHead>
                  <TableHead className={headClass}>Metric</TableHead>
                  <TableHead className={cn(headClass, "text-right")}>Value</TableHead>
                  <TableHead className={cn(headClass, "text-right")}>z-score</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleAnomalies.map((item, i) => {
                  const seriesKey = `${item.anomaly.metric_type}@${item.anomaly.device_id}`;
                  return (
                    <TableRow
                      key={`${item.runLabel}-${seriesKey}-${item.anomaly.timestamp_ns}-${i}`}
                    >
                      <TableCell className={cellClass}>
                        <span className="inline-flex items-center gap-2">
                          <span
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: item.color }}
                            aria-hidden
                          />
                          <span className="font-medium">{item.runLabel}</span>
                        </span>
                      </TableCell>
                      <TableCell
                        className={cn(cellClass, "text-muted-foreground tabular-nums")}
                      >
                        {formatAnomalyTimestampNs(item.anomaly.timestamp_ns)}
                      </TableCell>
                      <TableCell className={cellClass}>
                        {formatAnalysisKeyLabel(seriesKey)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "text-right tabular-nums")}>
                        {fmtMetric(metricType, item.anomaly.value)}
                      </TableCell>
                      <TableCell className={cn(cellClass, "text-right tabular-nums")}>
                        <Badge variant="destructive">
                          {formatNumber(item.anomaly.z_score, 2)}σ
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {hiddenAnomalies > 0 && (
              <div className="border-t border-border bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
                Showing first {MAX_ANOMALY_ROWS} of {allAnomalies.length} anomalies.
              </div>
            )}
          </div>
        )}
      </CollapsibleSection>
    </div>
  );
}
