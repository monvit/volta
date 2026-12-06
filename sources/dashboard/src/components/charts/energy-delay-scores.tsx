import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { isPowerMetric, scoreStretches, type IntegrateFailure } from "@/lib/energy";
import { formatNumber } from "@/lib/format";
import { formatMetricValue } from "@/lib/metrics";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import { cn } from "@/lib/utils";

const headClass = "h-auto px-3 py-2 text-[10px] tracking-wide text-muted-foreground uppercase";
const cellClass = "px-3 py-2 whitespace-normal";

const REASON: Record<IntegrateFailure, string> = {
  gap: "gap in power samples",
  short: "not enough power samples to integrate",
};

function formatJoules(joules: number) {
  if (Math.abs(joules) >= 1000) return `${formatNumber(joules / 1000, 1)} kJ`;
  return `${formatNumber(joules, 1)} J`;
}

function formatScore(value: number) {
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

interface EnergyDelayScoresProps {
  metricType: MetricType;
  series: { label: string; color: string; xs: number[]; ys: number[] }[];
}

export function EnergyDelayScores({ metricType, series }: EnergyDelayScoresProps) {
  const [kText, setKText] = useState("2");
  const k = Number(kText);
  const kValid = Number.isFinite(k) && k > 1;
  const rows = useMemo(() => scoreStretches(metricType, series, k), [metricType, series, k]);

  if (!isPowerMetric(metricType) || series.length === 0) return null;

  const warnings = rows.flatMap((row) =>
    row.reason ? [`${row.label}: ${REASON[row.reason]}`] : [],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h3 className="font-heading text-sm font-medium">Energy-delay</h3>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Avg power is energy divided by the covered time. The first series is the baseline and
            scores EDS 1. Lower is better.
          </p>
        </div>
        <div className="flex w-28 shrink-0 flex-col gap-1">
          <Label
            htmlFor="compare-k"
            className="text-[10px] tracking-wide text-muted-foreground uppercase"
          >
            k
          </Label>
          <Input
            id="compare-k"
            type="number"
            min={1.1}
            step={0.1}
            value={kText}
            aria-invalid={!kValid}
            onChange={(event) => setKText(event.target.value)}
          />
        </div>
      </div>
      {!kValid && <p className="text-xs text-destructive">k must be greater than 1.</p>}
      {warnings.length > 0 && (
        <Alert variant="warning">
          <AlertDescription>
            <ul className="flex flex-col gap-1 pl-4">
              {warnings.map((warning) => (
                <li key={warning} className="list-disc">
                  {warning}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <div className="border border-border">
        <Table className="min-w-[720px]">
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className={headClass}>Series</TableHead>
              <TableHead className={headClass}>Energy</TableHead>
              <TableHead className={headClass}>Avg power</TableHead>
              <TableHead className={headClass}>EDP</TableHead>
              <TableHead className={headClass}>ED²P</TableHead>
              <TableHead className={headClass}>EDS</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.label}>
                <TableCell className={cellClass}>
                  <span className="inline-flex items-center gap-2">
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: row.color }}
                      aria-hidden
                    />
                    <span className="font-medium">{row.label}</span>
                  </span>
                </TableCell>
                <TableCell className={cn(cellClass, "tabular-nums")}>
                  {row.energy ? formatJoules(row.energy.energyJ) : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "tabular-nums")}>
                  {row.energy ? formatWatts(metricType, row.energy.meanPowerW) : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "tabular-nums")}>
                  {row.energy ? `${formatScore(row.energy.edp)} J·s` : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "tabular-nums")}>
                  {row.energy ? `${formatScore(row.energy.ed2p)} J·s²` : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "font-heading tabular-nums")}>
                  {row.eds == null ? "—" : formatNumber(row.eds, 3)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function formatWatts(metric: MetricType, watts: number) {
  const { value, unit } = formatMetricValue(metric, watts);
  return unit ? `${value} ${unit}` : value;
}
