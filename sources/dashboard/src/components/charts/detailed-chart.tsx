import { useCallback, useMemo, useRef } from "react";
import type uPlot from "uplot";
import { useChartChromeColors } from "@/components/charts/chart-chrome";
import { UplotReact, chartTooltipPlugin, type ChartTooltipSeries } from "@/lib/uplot-react";
import { useMeasuredWidth } from "@/hooks/use-measured-width";

export interface ChartOverlayLine {
  label: string;
  values: (number | null)[];
  stroke: string;
  width?: number;
  dash?: number[];
  fill?: string;
  hidden?: boolean;
  skipTooltip?: boolean;
  /** Invisible boundary line for uPlot bands (series must stay `show: true`). */
  bandBoundary?: boolean;
}

function overlayMetaSignature(overlays: ChartOverlayLine[] | undefined): string {
  return (overlays ?? [])
    .map((o) =>
      [
        o.label,
        o.stroke,
        o.width ?? "",
        o.dash?.join(",") ?? "",
        o.fill ?? "",
        o.hidden ? 1 : 0,
        o.skipTooltip ? 1 : 0,
        o.bandBoundary ? 1 : 0,
      ].join("\0"),
    )
    .join("\n");
}

interface DetailedChartProps {
  /** Unix epoch milliseconds. */
  times: number[];
  values: number[];
  color: string;
  label: string;
  formatValue: (value: number) => string;
  height?: number;
  className?: string;
  overlays?: ChartOverlayLine[];
  bands?: uPlot.Band[];
  rawHidden?: boolean;
  rawDimmed?: boolean;
  /** First-line series label in tooltip (defaults to primary `label`). */
  rawTooltipLabel?: string;
}

/** Full axis line chart for a time series. */
export function DetailedChart({
  times,
  values,
  color,
  label,
  formatValue,
  height = 260,
  className,
  overlays,
  bands,
  rawHidden = false,
  rawDimmed = false,
  rawTooltipLabel = "Raw",
}: DetailedChartProps) {
  const [ref, width] = useMeasuredWidth();
  const { axis: chartAxis, grid: chartGrid } = useChartChromeColors();
  const zoomedRef = useRef(false);
  // Series options omit sample values. Keying them on visual metadata keeps uPlot
  // from recreating the chart (and dropping zoom) on every live sample.
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;
  const bandsRef = useRef(bands);
  bandsRef.current = bands;

  const resetScales = useCallback(() => !zoomedRef.current, []);

  const overlayMetaKey = overlayMetaSignature(overlays);
  const bandsKey = JSON.stringify(bands ?? []);

  const data = useMemo(() => {
    const x = times.map((t) => t / 1000);
    const dataSeries: uPlot.AlignedData = [x, values];
    for (const overlay of overlays ?? []) {
      dataSeries.push(overlay.values);
    }
    return dataSeries;
  }, [times, values, overlays]);

  const { chartSeries, tooltipSeries } = useMemo(() => {
    const series: uPlot.Series[] = [{}];
    // Sample values stay on the ref so a live tick updates data without rebuilding
    // series options and dropping zoom. `overlayMetaKey` is what refreshes this memo.
    const currentOverlays = overlaysRef.current ?? [];
    const layoutKey = overlayMetaKey;

    const rawStroke = rawDimmed ? `${color}66` : color;
    const rawWidth = rawDimmed ? 1 : 1.5;
    const rawFill = rawHidden || rawDimmed ? undefined : `${color}1f`;

    series.push({
      label,
      stroke: rawStroke,
      width: rawWidth,
      fill: rawFill,
      show: !rawHidden,
      points: { show: false },
      value: (_u, v) => (v == null ? "—" : formatValue(v)),
    });

    const tooltip: ChartTooltipSeries[] = [];
    if (!rawHidden) {
      tooltip.push({
        seriesIdx: 1,
        label: rawTooltipLabel,
        color: rawDimmed ? `${color}aa` : color,
        formatValue,
      });
    }

    let seriesIdx = 2;
    for (const overlay of currentOverlays) {
      const boundary = overlay.bandBoundary === true;
      series.push({
        label: overlay.label,
        stroke: boundary ? "transparent" : overlay.stroke,
        width: boundary ? 0 : (overlay.width ?? 2),
        dash: boundary ? undefined : overlay.dash,
        fill: boundary ? undefined : overlay.fill,
        show: boundary ? true : !overlay.hidden,
        points: { show: false },
        value: (_u, v) => (v == null ? "—" : formatValue(v)),
      });
      if (!overlay.hidden && !overlay.skipTooltip && !boundary) {
        tooltip.push({
          seriesIdx,
          label: overlay.label,
          color: overlay.stroke,
          formatValue,
        });
      }
      seriesIdx += 1;
    }

    return { chartSeries: series, tooltipSeries: tooltip, layoutKey };
  }, [overlayMetaKey, color, label, formatValue, rawHidden, rawDimmed, rawTooltipLabel]);

  const { bands: resolvedBands } = useMemo(
    () => ({ bands: bandsRef.current ?? [], bandsKey }),
    [bandsKey],
  );

  const tooltipPlugin = useMemo(
    () => chartTooltipPlugin(formatValue, tooltipSeries.length > 0 ? tooltipSeries : undefined),
    [formatValue, tooltipSeries],
  );

  const baseOptions = useMemo(
    () =>
      ({
        scales: { x: { time: true } },
        legend: { show: false },
        bands: resolvedBands,
        plugins: [tooltipPlugin],
        hooks: {
          setSelect: [
            (u) => {
              if (u.select.width > 0) zoomedRef.current = true;
            },
          ],
        },
        cursor: {
          y: false,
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
        series: chartSeries,
      }) satisfies Omit<uPlot.Options, "width" | "height">,
    [chartAxis, chartGrid, formatValue, tooltipPlugin, chartSeries, resolvedBands],
  );

  const options = useMemo<uPlot.Options>(
    () => ({ ...baseOptions, width: Math.max(width, 1), height }),
    [baseOptions, width, height],
  );

  const ready = times.length > 1 && values.length > 1;

  return (
    <div ref={ref} className={className}>
      {width > 0 && ready && <UplotReact options={options} data={data} resetScales={resetScales} />}
    </div>
  );
}
