import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AnalysisResult } from "@/lib/analysis";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import { formatMetricValue } from "@/lib/metrics";

interface AnalysisResultsPanelProps {
  result: AnalysisResult;
  metricType: MetricType;
  sigma: number;
  alpha?: number;
  beta?: number;
}

function fmtMetric(type: MetricType, v: number) {
  const { value, unit } = formatMetricValue(type, v);
  return unit ? `${value} ${unit}` : value;
}

export function AnalysisResultsPanel({
  result,
  metricType,
  sigma,
  alpha,
  beta,
}: AnalysisResultsPanelProps) {
  if (
    result.series.length === 0 &&
    result.energy_delays.length === 0 &&
    result.correlations.length === 0 &&
    result.anomalies.length === 0 &&
    result.warnings.length === 0
  ) {
    return <p className="text-xs text-muted-foreground">Analysis produced no data.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[10px] tracking-wide text-muted-foreground uppercase">
        Analysis results (volta_analysis) · z-score &gt; {sigma}σ
      </p>
      {result.series.length > 0 && (
        <div className="border border-border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>Metric</TableHead>
                <TableHead>Samples</TableHead>
                <TableHead>Mean</TableHead>
                <TableHead>Median</TableHead>
                <TableHead>StdDev</TableHead>
                <TableHead>Delta vs baseline</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.series.map((s, i) => (
                <TableRow key={`${s.metric_type}@${s.device_id}-${i}`}>
                  <TableCell>{s.metric_type}</TableCell>
                  <TableCell>{s.count}</TableCell>
                  <TableCell>{fmtMetric(metricType, s.mean)}</TableCell>
                  <TableCell>{fmtMetric(metricType, s.median)}</TableCell>
                  <TableCell>{fmtMetric(metricType, s.stddev)}</TableCell>
                  <TableCell>
                    {s.delta_mean_pct == null ? "—" : `${s.delta_mean_pct.toFixed(1)}%`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {result.energy_delays.length > 0 && (
        <div className="border border-border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>Metric</TableHead>
                <TableHead>EDP</TableHead>
                <TableHead>ED²P</TableHead>
                <TableHead>EDS</TableHead>
                <TableHead>Params</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.energy_delays.map((ed, i) => (
                <TableRow key={`${ed.metric_type}@${ed.device_id}-${i}`}>
                  <TableCell>{ed.metric_type}</TableCell>
                  <TableCell>{ed.edp.toFixed(2)}</TableCell>
                  <TableCell>{ed.ed2p.toFixed(2)}</TableCell>
                  <TableCell>{ed.eds.toFixed(2)}</TableCell>
                  <TableCell className="text-xs font-medium">
                    α={alpha ?? 1.0} β={beta ?? 0.0}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {result.correlations.length > 0 && (
        <div className="border border-border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>Correlation</TableHead>
                <TableHead>Pearson r</TableHead>
                <TableHead>n</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.correlations.map((c, i) => (
                <TableRow key={`${c.x}-${c.y}-${i}`}>
                  <TableCell>
                    {c.x} ~ {c.y}
                  </TableCell>
                  <TableCell>{c.pearson_r.toFixed(3)}</TableCell>
                  <TableCell>{c.n}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {result.regressions.length > 0 && (
        <div className="border border-border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>Series X</TableHead>
                <TableHead>Series Y</TableHead>
                <TableHead>Slope</TableHead>
                <TableHead>Intercept</TableHead>
                <TableHead>R²</TableHead>
                <TableHead>n</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.regressions.map((r, i) => (
                <TableRow key={`${r.x}-${r.y}-${i}`}>
                  <TableCell>{r.x}</TableCell>
                  <TableCell>{r.y}</TableCell>
                  <TableCell>{r.slope.toFixed(4)}</TableCell>
                  <TableCell>{r.intercept.toFixed(2)}</TableCell>
                  <TableCell>{r.r_squared.toFixed(3)}</TableCell>
                  <TableCell>{r.n}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {result.anomalies.length > 0 && (
        <div className="border border-border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>Anomaly</TableHead>
                <TableHead>Value</TableHead>
                <TableHead>z-score</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.anomalies.map((a, i) => (
                <TableRow key={`${a.metric_type}@${a.device_id}-${a.timestamp_ns}-${i}`}>
                  <TableCell>{a.metric_type}</TableCell>
                  <TableCell>{a.value.toFixed(2)}</TableCell>
                  <TableCell>{a.z_score.toFixed(2)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {result.warnings.length > 0 && (
        <div className="border border-border p-2">
          <p className="text-xs text-muted-foreground">Warnings: {result.warnings.join("; ")}</p>
        </div>
      )}
    </div>
  );
}
