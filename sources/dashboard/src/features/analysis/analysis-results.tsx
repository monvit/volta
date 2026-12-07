import { ChartLineIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AnalysisChart } from "@/features/analysis/analysis-chart";
import { CorrelationChart } from "@/features/analysis/correlation-chart";
import {
  describeAnalysisKey,
  describeAnalysisSeries,
  describeCorrelation,
  formatAnalysisKeyLabel,
  formatAnomalyTimestampNs,
  formatEd2p,
  formatEdp,
  formatEnergyJoules,
  formatGeneratedAt,
  type AnalysisResult,
  type MovingAverageSeries,
} from "@/lib/analysis";
import { formatNumber } from "@/lib/format";
import { CATEGORIES } from "@/lib/metrics";
import { cn } from "@/lib/utils";

interface AnalysisResultsProps {
  result: AnalysisResult;
  smaPeriod: number;
  emaPeriod: number;
  sigma: number;
  bucketSeconds: number;
}

const MAX_ANOMALY_ROWS = 200;

const headClass = "h-auto px-3 py-2 text-[10px] tracking-wide text-muted-foreground uppercase";
const anomalyHeadClass =
  "sticky top-0 z-10 h-auto bg-muted/80 px-3 py-2 text-[10px] tracking-wide text-muted-foreground uppercase backdrop-blur-xs";

function latestMovingAverage(series?: MovingAverageSeries) {
  if (!series?.points.length) return undefined;
  let latest = series.points[0];
  for (const point of series.points) {
    if (point.timestamp_ns >= latest.timestamp_ns) latest = point;
  }
  return latest;
}

export function AnalysisResults({
  result,
  smaPeriod,
  emaPeriod,
  sigma,
  bucketSeconds,
}: AnalysisResultsProps) {
  const rollupsByKey = new Map(
    result.rollups.map((item) => [`${item.metric_type}@${item.device_id}`, item]),
  );
  const averagesByKey = new Map(
    (result.moving_averages ?? []).map((item) => [`${item.metric_type}@${item.device_id}`, item]),
  );
  const regressionsByPair = new Map(
    result.regressions.map((item) => [`${item.x}::${item.y}`, item]),
  );

  const energyDelays = result.energy_delays ?? [];
  const visibleAnomalies = result.anomalies.slice(0, MAX_ANOMALY_ROWS);
  const hiddenAnomalies = result.anomalies.length - visibleAnomalies.length;

  return (
    <div className="flex flex-col gap-4 pt-1 text-xs">
      <Separator />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ChartLineIcon className="size-4 text-muted-foreground" />
          <h3 className="font-heading text-sm font-medium">Analysis results</h3>
          <Badge variant="secondary">{result.series.length} series</Badge>
          <Badge variant={result.anomalies.length > 0 ? "destructive" : "outline"}>
            {result.anomalies.length} {result.anomalies.length === 1 ? "anomaly" : "anomalies"}
          </Badge>
          {result.warnings.length > 0 && (
            <Badge variant="warning">
              {result.warnings.length} {result.warnings.length === 1 ? "warning" : "warnings"}
            </Badge>
          )}
        </div>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {formatGeneratedAt(result.generated_at)} · {bucketSeconds}s buckets · {result.source}
        </span>
      </div>

      {result.warnings.length > 0 && (
        <Alert variant="warning">
          <WarningCircleIcon />
          <AlertTitle>Warnings</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1 pl-4">
              {result.warnings.map((warning, idx) => (
                <li key={`${warning}-${idx}`} className="list-disc">
                  {warning}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {result.series.length > 0 && (
        <CollapsibleSection
          title="General Statistics & Trends"
          badge={<Badge variant="secondary">{result.series.length} series</Badge>}
          defaultOpen
        >
          <div
            className={
              result.series.length === 1
                ? "grid grid-cols-1 gap-4"
                : "grid grid-cols-1 gap-4 xl:grid-cols-2"
            }
          >
            {result.series.map((item) => {
              const key = `${item.metric_type}@${item.device_id}`;
              const display = describeAnalysisSeries(item.metric_type, item.device_id);
              const categoryMeta = CATEGORIES.find((c) => c.id === display.category);
              const Icon = categoryMeta?.icon;
              const rollup = rollupsByKey.get(key);
              const ma = averagesByKey.get(key);
              const latestMa = latestMovingAverage(ma);

              return (
                <Card key={key} size="sm" className="gap-3 px-(--card-spacing)">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {Icon && <Icon className="size-4 text-muted-foreground" />}
                      <span className="font-heading text-sm font-medium">{display.title}</span>
                      <Badge variant="outline">{display.categoryLabel}</Badge>
                      {display.deviceLabel && (
                        <Badge variant="secondary">{display.deviceLabel}</Badge>
                      )}
                    </div>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      n = {formatNumber(item.count, 0)} samples
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <StatCell label="Mean" value={display.formatValue(item.mean)} />
                    <StatCell label="Median" value={display.formatValue(item.median)} />
                    <StatCell label="Latest" value={display.formatValue(item.last)} />
                    <StatCell label="First" value={display.formatValue(item.first)} />
                    <StatCell label="Min" value={display.formatValue(item.min)} />
                    <StatCell label="Max" value={display.formatValue(item.max)} />
                    <StatCell label="Std Dev" value={display.formatValue(item.stddev)} />
                    <StatCell
                      label={`SMA(${smaPeriod}) / EMA(${emaPeriod})`}
                      value={`${latestMa?.sma == null ? "—" : display.formatValue(latestMa.sma)} / ${latestMa ? display.formatValue(latestMa.ema) : "—"}`}
                    />
                  </div>

                  <AnalysisChart
                    rollup={rollup}
                    movingAverage={ma}
                    formatValue={display.formatValue}
                  />
                </Card>
              );
            })}
          </div>
        </CollapsibleSection>
      )}

      {energyDelays.length > 0 && (
        <CollapsibleSection
          title="Energy Analysis"
          badge={<Badge variant="secondary">{energyDelays.length} series</Badge>}
          defaultOpen
        >
          <div className="overflow-x-auto border border-border">
            <Table className="min-w-[560px]">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className={headClass}>Series</TableHead>
                  <TableHead className={headClass}>Energy</TableHead>
                  <TableHead className={headClass}>Avg Power</TableHead>
                  <TableHead className={headClass}>EDP</TableHead>
                  <TableHead className={headClass}>ED²P</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {energyDelays.map((score, index) => {
                  const seriesKey = `${score.metric_type}@${score.device_id}`;
                  const display = describeAnalysisSeries(score.metric_type, score.device_id);
                  return (
                    <TableRow key={`${seriesKey}-${index}`}>
                      <TableCell className="px-3 py-2 font-medium whitespace-normal">
                        {formatAnalysisKeyLabel(seriesKey)}
                      </TableCell>
                      <TableCell className="px-3 py-2 tabular-nums">
                        {formatEnergyJoules(score.energy_j)}
                      </TableCell>
                      <TableCell className="px-3 py-2 tabular-nums">
                        {display.formatValue(score.mean_power_w)}
                      </TableCell>
                      <TableCell className="px-3 py-2 tabular-nums">
                        {formatEdp(score.edp)}
                      </TableCell>
                      <TableCell className="px-3 py-2 tabular-nums">
                        {formatEd2p(score.ed2p)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CollapsibleSection>
      )}

      <CollapsibleSection
        title="Correlation & Regression"
        badge={
          <Badge variant={result.correlations.length > 0 ? "secondary" : "outline"}>
            {result.correlations.length} {result.correlations.length === 1 ? "pair" : "pairs"}
          </Badge>
        }
        defaultOpen
      >
        {result.correlations.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No correlation available. Select two or more series and check the warnings for details.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {result.correlations.map((corr) => {
              const reg = regressionsByPair.get(`${corr.x}::${corr.y}`);
              const strength = describeCorrelation(corr.pearson_r);
              const xDisplay = describeAnalysisKey(corr.x);
              const yDisplay = describeAnalysisKey(corr.y);
              const xRollup = rollupsByKey.get(corr.x);
              const yRollup = rollupsByKey.get(corr.y);
              const interceptSign = reg && reg.intercept < 0 ? "−" : "+";

              return (
                <Card key={`${corr.x}-${corr.y}`} size="sm" className="gap-3 px-(--card-spacing)">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-heading text-sm font-medium">
                        {formatAnalysisKeyLabel(corr.x)}
                      </span>
                      <span className="text-muted-foreground">vs</span>
                      <span className="font-heading text-sm font-medium">
                        {formatAnalysisKeyLabel(corr.y)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={strength.variant}>{strength.label}</Badge>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        n = {formatNumber(corr.n, 0)} buckets
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <StatCell label="Pearson r" value={formatNumber(corr.pearson_r, 3)} />
                    {reg && <StatCell label="R² (fit)" value={formatNumber(reg.r_squared, 3)} />}
                    {reg && (
                      <StatCell
                        label="Linear model"
                        value={`${yDisplay.title} = ${formatNumber(reg.slope, 4)} × ${xDisplay.title} ${interceptSign} ${formatNumber(Math.abs(reg.intercept), 4)}`}
                      />
                    )}
                  </div>
                  {xRollup && yRollup ? (
                    <CorrelationChart
                      xRollup={xRollup}
                      yRollup={yRollup}
                      regression={reg}
                      xLabel={formatAnalysisKeyLabel(corr.x)}
                      yLabel={formatAnalysisKeyLabel(corr.y)}
                      formatX={xDisplay.formatValue}
                      formatY={yDisplay.formatValue}
                    />
                  ) : (
                    <p className="text-muted-foreground">
                      Bucket data is unavailable for this correlation.
                    </p>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Anomalies"
        badge={
          <Badge variant={result.anomalies.length > 0 ? "destructive" : "outline"}>
            {result.anomalies.length}
          </Badge>
        }
        meta={<span>Threshold: &gt; {formatNumber(sigma, 1)}σ</span>}
        defaultOpen
      >
        {result.anomalies.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No samples exceeded {formatNumber(sigma, 1)}σ in the selected window.
          </p>
        ) : (
          <div className="max-h-72 overflow-auto border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className={anomalyHeadClass}>Timestamp</TableHead>
                  <TableHead className={anomalyHeadClass}>Series</TableHead>
                  <TableHead className={cn(anomalyHeadClass, "text-right")}>Value</TableHead>
                  <TableHead className={cn(anomalyHeadClass, "text-right")}>Deviation</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleAnomalies.map((anomaly, index) => {
                  const seriesKey = `${anomaly.metric_type}@${anomaly.device_id}`;
                  const display = describeAnalysisSeries(anomaly.metric_type, anomaly.device_id);
                  return (
                    <TableRow key={`${seriesKey}-${anomaly.timestamp_ns}-${index}`}>
                      <TableCell className="px-3 py-2 whitespace-normal text-muted-foreground tabular-nums">
                        {formatAnomalyTimestampNs(anomaly.timestamp_ns)}
                      </TableCell>
                      <TableCell className="px-3 py-2 font-medium whitespace-normal">
                        {formatAnalysisKeyLabel(seriesKey)}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-right whitespace-normal tabular-nums">
                        {display.formatValue(anomaly.value)}
                      </TableCell>
                      <TableCell className="px-3 py-2 text-right whitespace-normal">
                        <Badge variant="destructive">{formatNumber(anomaly.z_score, 2)}σ</Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {hiddenAnomalies > 0 && (
              <div className="border-t border-border bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
                Showing first {MAX_ANOMALY_ROWS} of {result.anomalies.length} anomalies.
              </div>
            )}
          </div>
        )}
      </CollapsibleSection>
    </div>
  );
}

function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 border border-border bg-muted/20 px-2.5 py-1.5">
      <span className="text-[10px] tracking-wide text-muted-foreground uppercase">{label}</span>
      <span className="font-heading text-xs font-medium tabular-nums break-words">{value}</span>
    </div>
  );
}
