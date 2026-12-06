import { useCallback, useMemo, useRef } from "react";
import type uPlot from "uplot";
import { useChartChromeColors } from "@/components/charts/chart-chrome";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { formatRelativeElapsed } from "@/lib/compare";
import { formatClockTime } from "@/lib/format";
import { UplotReact, comparisonTooltipPlugin } from "@/lib/uplot-react";

export interface ComparisonChartSeries {
  label: string;
  color: string;
  values: (number | null)[];
}

interface ComparisonChartProps {
  /** Shared X column (epoch seconds when `timeAxis`, else elapsed seconds). */
  x: number[];
  series: ComparisonChartSeries[];
  formatValue: (value: number) => string;
  /** When true, X is Unix epoch seconds with time-scale formatting. */
  timeAxis?: boolean;
  height?: number;
  className?: string;
}

export function ComparisonChart({
  x,
  series,
  formatValue,
  timeAxis = false,
  height = 280,
  className,
}: ComparisonChartProps) {
  const [ref, width] = useMeasuredWidth();
  const { axis: chartAxis, grid: chartGrid } = useChartChromeColors();
  const zoomedRef = useRef(false);

  const resetScales = useCallback(() => !zoomedRef.current, []);

  const formatX = useCallback(
    (v: number) => (timeAxis ? formatClockTime(v * 1000) : formatRelativeElapsed(v)),
    [timeAxis],
  );

  const labels = useMemo(() => series.map((s) => s.label), [series]);
  const colors = useMemo(() => series.map((s) => s.color), [series]);

  const tooltipPlugin = useMemo(
    () => comparisonTooltipPlugin(formatX, formatValue, labels, colors),
    [formatX, formatValue, labels, colors],
  );

  const data = useMemo<uPlot.AlignedData>(() => [x, ...series.map((s) => s.values)], [x, series]);

  const axisFormatX = useCallback(
    (_u: uPlot, splits: number[]) => splits.map((v) => formatX(v)),
    [formatX],
  );

  const baseOptions = useMemo(
    () =>
      ({
        scales: { x: { time: timeAxis } },
        legend: {
          show: true,
          live: false,
        },
        plugins: [tooltipPlugin],
        hooks: {
          setSelect: [
            (u) => {
              if (u.select.width > 0) zoomedRef.current = true;
            },
          ],
        },
        cursor: {
          drag: { x: true, y: false },
          points: { size: 5 },
          bind: {
            dblclick: (_u, _targ, handler) => (e) => {
              zoomedRef.current = false;
              return handler(e);
            },
          },
        },
        axes: [
          {
            stroke: chartAxis,
            grid: { stroke: chartGrid, width: 1 },
            ticks: { stroke: chartGrid, width: 1 },
            font: "11px monospace",
            values: axisFormatX,
          },
          {
            stroke: chartAxis,
            grid: { stroke: chartGrid, width: 1 },
            ticks: { stroke: chartGrid, width: 1 },
            font: "11px monospace",
            size: 60,
            values: (_u, splits) => splits.map(formatValue),
          },
        ],
        series: [
          {},
          ...labels.map((label, i) => ({
            label,
            stroke: colors[i],
            width: 1.5,
            points: { show: false },
            spanGaps: true,
            value: (_u: uPlot, v: number | null) => (v == null ? "—" : formatValue(v)),
          })),
        ],
      }) satisfies Omit<uPlot.Options, "width" | "height">,
    [chartAxis, chartGrid, labels, colors, formatValue, tooltipPlugin, timeAxis, axisFormatX],
  );

  const options = useMemo<uPlot.Options>(
    () => ({ ...baseOptions, width: Math.max(width, 1), height }),
    [baseOptions, width, height],
  );

  const ready = x.length > 1 && series.length > 0 && series.some((s) => s.values.length > 1);

  return (
    <div ref={ref} className={className}>
      {width > 0 && ready && <UplotReact options={options} data={data} resetScales={resetScales} />}
    </div>
  );
}
