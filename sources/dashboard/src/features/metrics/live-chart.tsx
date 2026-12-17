import { useCallback, useMemo } from "react";
import type uPlot from "uplot";
import { useChartChromeColors } from "@/components/charts/chart-chrome";
import { DetailedChart, type ChartOverlayLine } from "@/components/charts/detailed-chart";
import type { DetailChartFilterState } from "@/features/metrics/detail-chart-filters";
import { CATEGORY_COLOR } from "@/lib/color";
import { computeEma, computeRollingBand, computeSma } from "@/lib/filters";
import { getMetricMeta } from "@/lib/metrics";
import { computeStats } from "@/lib/stats";
import type { LiveSeries } from "@/stores/metrics-store";

interface LiveChartProps {
  series: LiveSeries;
  height?: number;
  color?: string;
  /** Overrides the live buffer, used by the history view. */
  times?: number[];
  values?: number[];
  filters?: DetailChartFilterState;
}

/** Live or history metric chart for a single series, with optional smoothing overlays. */
export function LiveChart({
  series,
  height = 260,
  color: colorOverride,
  times,
  values,
  filters,
}: LiveChartProps) {
  const color = colorOverride ?? CATEGORY_COLOR[series.category];
  const meta = getMetricMeta(series.type);
  const { axis: meanStroke } = useChartChromeColors();
  const plotTimes = times ?? series.times;
  const plotValues = values ?? series.values;

  const formatValue = useCallback(
    (v: number) => {
      const { value, unit } = meta.format(v);
      return unit ? `${value} ${unit}` : value;
    },
    [meta],
  );

  const smoothingActive = filters != null && filters.mode !== "none";
  const windowSize = filters?.windowSize ?? 15;
  const showRaw = filters?.showRaw ?? true;
  const showMean = filters?.showMean ?? false;
  const showBand = filters?.showBand ?? false;
  const rawDimmed = smoothingActive && showRaw;

  const stats = useMemo(() => computeStats(plotValues), [plotValues]);

  const smoothed = useMemo(() => {
    if (!smoothingActive || !filters) return null;
    return filters.mode === "sma"
      ? computeSma(plotValues, windowSize)
      : computeEma(plotValues, windowSize);
  }, [filters, plotValues, smoothingActive, windowSize]);

  const band = useMemo(
    () => (showBand ? computeRollingBand(plotValues, windowSize) : null),
    [showBand, plotValues, windowSize],
  );

  const { overlays, bands } = useMemo(() => {
    const lines: ChartOverlayLine[] = [];
    let upperIdx = 0;
    let lowerIdx = 0;
    let nextIdx = 2;

    if (smoothed && filters) {
      const smoothLabel = filters.mode === "sma" ? `SMA(${windowSize})` : `EMA(${windowSize})`;
      lines.push({
        label: smoothLabel,
        values: smoothed,
        stroke: color,
        width: 2.25,
        fill: smoothingActive && !showRaw ? `${color}18` : undefined,
      });
      nextIdx += 1;
    }

    if (showMean && Number.isFinite(stats.mean)) {
      const meanLine = Array.from({ length: plotValues.length }, () => stats.mean);
      lines.push({
        label: "Mean",
        values: meanLine,
        stroke: meanStroke,
        width: 1.25,
        dash: [6, 4],
      });
      nextIdx += 1;
    }

    if (band) {
      upperIdx = nextIdx;
      lines.push({
        label: "Upper σ",
        values: band.upper,
        stroke: "transparent",
        bandBoundary: true,
        skipTooltip: true,
      });
      nextIdx += 1;
      lowerIdx = nextIdx;
      lines.push({
        label: "Lower σ",
        values: band.lower,
        stroke: "transparent",
        bandBoundary: true,
        skipTooltip: true,
      });
    }

    const uBands: uPlot.Band[] =
      band && upperIdx > 0 && lowerIdx > 0
        ? [{ series: [upperIdx, lowerIdx], fill: `${color}30` }]
        : [];

    return { overlays: lines.length > 0 ? lines : undefined, bands: uBands };
  }, [
    smoothed,
    filters,
    windowSize,
    color,
    smoothingActive,
    showRaw,
    showMean,
    stats.mean,
    plotValues.length,
    band,
    meanStroke,
  ]);

  const legendItems = useMemo(() => {
    if (!filters) return null;

    type Item = { label: string; color: string; value: string | null };
    const items: Item[] = [];

    if (showRaw) {
      items.push({
        label: "Raw",
        color: rawDimmed ? `${color}aa` : color,
        value: Number.isFinite(stats.last) ? formatValue(stats.last) : null,
      });
    }

    if (smoothingActive && smoothed) {
      const smoothLabel = filters.mode === "sma" ? `SMA(${windowSize})` : `EMA(${windowSize})`;
      const lastSmooth = [...smoothed].reverse().find((v) => v != null) ?? null;
      items.push({
        label: smoothLabel,
        color,
        value: lastSmooth == null ? null : formatValue(lastSmooth),
      });
    }

    if (showMean && Number.isFinite(stats.mean)) {
      items.push({ label: "Mean", color: meanStroke, value: formatValue(stats.mean) });
    }

    return items;
  }, [
    filters,
    showRaw,
    rawDimmed,
    color,
    stats.last,
    stats.mean,
    formatValue,
    smoothingActive,
    smoothed,
    windowSize,
    showMean,
    meanStroke,
  ]);

  const smoothedDelta = useMemo(() => {
    if (!smoothingActive || !smoothed || !Number.isFinite(stats.last)) return null;
    const lastSmooth = [...smoothed].reverse().find((v) => v != null);
    if (lastSmooth == null) return null;
    return stats.last - lastSmooth;
  }, [smoothingActive, smoothed, stats.last]);

  return (
    <div className="flex flex-col">
      {legendItems && legendItems.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-[10px] text-muted-foreground">
          {legendItems.map((item) => (
            <span key={item.label} className="inline-flex items-center gap-1.5 tabular-nums">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ background: item.color }}
                aria-hidden
              />
              <span className="text-foreground/80">{item.label}</span>
              {item.value != null && (
                <span className="font-medium text-foreground">{item.value}</span>
              )}
            </span>
          ))}
          {smoothedDelta != null && (
            <span className="text-muted-foreground/80">
              Δ{" "}
              <span className="font-medium text-foreground tabular-nums">
                {smoothedDelta >= 0 ? "+" : ""}
                {formatValue(smoothedDelta)}
              </span>
            </span>
          )}
        </div>
      )}
      <div className="p-3">
        <DetailedChart
          key={series.key}
          times={plotTimes}
          values={plotValues}
          color={color}
          label={series.label}
          formatValue={formatValue}
          height={height}
          overlays={overlays}
          bands={bands.length > 0 ? bands : undefined}
          rawHidden={!showRaw}
          rawDimmed={rawDimmed}
        />
      </div>
    </div>
  );
}
