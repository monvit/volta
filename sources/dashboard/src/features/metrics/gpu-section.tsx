import { useMemo, useState } from "react";
import { GraphicsCardIcon, RowsIcon, SquaresFourIcon } from "@phosphor-icons/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MetricCard } from "@/features/metrics/metric-card";
import { formatBytes, formatCelsius, formatPercent, formatWatts } from "@/lib/format";
import {
  GPU_METRIC_TYPE,
  groupGpuByMetric,
  groupGpuSeries,
  summarizeGpuGroups,
  type GpuDeviceGroup,
} from "@/lib/gpu-groups";
import type { LiveSeries } from "@/stores/metrics-store";
import { useGpuGroupMode, useUiActions } from "@/stores/ui-store";

interface GpuSectionProps {
  series: readonly LiveSeries[];
  onOpen: (key: string) => void;
}

function fmt(formatted: { value: string; unit: string }) {
  return formatted.unit ? `${formatted.value} ${formatted.unit}` : formatted.value;
}

function formatMetricAggregate(type: number, items: readonly { series: LiveSeries }[]) {
  const finite = items.map((i) => i.series.last).filter((v) => Number.isFinite(v));
  if (finite.length < 2) return null;

  if (type === GPU_METRIC_TYPE.POWER) {
    const sum = finite.reduce((acc, v) => acc + v, 0);
    return `Total ${fmt(formatWatts(sum))}`;
  }
  if (type === GPU_METRIC_TYPE.VRAM_USED) {
    const sum = finite.reduce((acc, v) => acc + v, 0);
    return `Total ${fmt(formatBytes(sum))}`;
  }
  if (type === GPU_METRIC_TYPE.TEMPERATURE) {
    const peak = Math.max(...finite);
    return `Peak ${fmt(formatCelsius(peak))}`;
  }
  if (
    type === GPU_METRIC_TYPE.UTILIZATION ||
    type === GPU_METRIC_TYPE.SHARED_MEMORY_UTILIZATION ||
    type === GPU_METRIC_TYPE.COMPUTE_UNIT_UTILIZATION ||
    type === GPU_METRIC_TYPE.REGISTER_UTILIZATION
  ) {
    const avg = finite.reduce((acc, v) => acc + v, 0) / finite.length;
    return `Avg ${fmt(formatPercent(avg))}`;
  }
  return null;
}

function GpuInlineStats({ gpu }: { gpu: GpuDeviceGroup<LiveSeries> }) {
  const parts: string[] = [];
  if (gpu.summary.powerW != null) parts.push(fmt(formatWatts(gpu.summary.powerW)));
  if (gpu.summary.utilizationPct != null) parts.push(fmt(formatPercent(gpu.summary.utilizationPct)));
  if (gpu.summary.tempC != null) parts.push(fmt(formatCelsius(gpu.summary.tempC)));
  if (gpu.summary.vramUsedBytes != null) parts.push(fmt(formatBytes(gpu.summary.vramUsedBytes)));

  if (parts.length === 0) return null;
  return (
    <span className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
      {parts.map((part, idx) => (
        <span key={part} className="inline-flex items-center gap-2">
          {idx > 0 && <span className="text-border">·</span>}
          <span>{part}</span>
        </span>
      ))}
    </span>
  );
}

export function GpuSection({ series, onOpen }: GpuSectionProps) {
  const groupMode = useGpuGroupMode();
  const { setGpuGroupMode } = useUiActions();
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("all");

  const gpuGroups = useMemo(() => groupGpuSeries(series), [series]);
  const aggregate = useMemo(() => summarizeGpuGroups(gpuGroups), [gpuGroups]);
  const isMultiGpu = gpuGroups.length > 1;

  // Reset filter to "all" if the selected GPU is no longer present (e.g. agent switched).
  const activeDeviceId =
    selectedDeviceId !== "all" && gpuGroups.some((g) => g.deviceId === selectedDeviceId)
      ? selectedDeviceId
      : "all";

  const visibleGroups = useMemo(
    () =>
      activeDeviceId === "all"
        ? gpuGroups
        : gpuGroups.filter((g) => g.deviceId === activeDeviceId),
    [activeDeviceId, gpuGroups],
  );

  const metricGroups = useMemo(() => groupGpuByMetric(visibleGroups), [visibleGroups]);

  if (gpuGroups.length === 0) return null;

  // Single GPU: render cleanly without multi-GPU grouping chrome.
  if (!isMultiGpu) {
    const [gpu] = gpuGroups;
    return (
      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <GraphicsCardIcon className="size-4 text-muted-foreground" />
          <h2 className="font-heading text-sm font-medium">GPU</h2>
          <span className="text-xs text-muted-foreground">{gpu.series.length}</span>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
          {gpu.series.map((s) => (
            <MetricCard key={s.key} series={s} onOpen={onOpen} />
          ))}
        </div>
      </section>
    );
  }

  const summaryItems: { label: string; value: string }[] = [];
  if (aggregate.totalPowerW != null) {
    summaryItems.push({ label: "Total Power", value: fmt(formatWatts(aggregate.totalPowerW)) });
  }
  if (aggregate.avgUtilizationPct != null) {
    summaryItems.push({
      label: "Avg Util",
      value: fmt(formatPercent(aggregate.avgUtilizationPct)),
    });
  }
  if (aggregate.maxTempC != null) {
    summaryItems.push({ label: "Peak Temp", value: fmt(formatCelsius(aggregate.maxTempC)) });
  }
  if (aggregate.totalVramUsedBytes != null) {
    summaryItems.push({
      label: "Total VRAM",
      value: fmt(formatBytes(aggregate.totalVramUsedBytes)),
    });
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <GraphicsCardIcon className="size-4 text-muted-foreground" />
        <h2 className="font-heading text-sm font-medium">GPU</h2>
        <Badge variant="secondary" className="tabular-nums">
          {gpuGroups.length} GPUs
        </Badge>
        <span className="text-xs text-muted-foreground tabular-nums">{series.length} metrics</span>

        {activeDeviceId === "all" && (
          <div className="ml-auto flex items-center gap-1 border border-border p-0.5">
            <Button
              type="button"
              variant={groupMode === "gpu" ? "secondary" : "ghost"}
              size="xs"
              onClick={() => setGpuGroupMode("gpu")}
            >
              <RowsIcon />
              By GPU
            </Button>
            <Button
              type="button"
              variant={groupMode === "metric" ? "secondary" : "ghost"}
              size="xs"
              onClick={() => setGpuGroupMode("metric")}
            >
              <SquaresFourIcon />
              By Metric
            </Button>
          </div>
        )}
      </div>

      {summaryItems.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {summaryItems.map((item) => (
            <div
              key={item.label}
              className="flex flex-col gap-0.5 border border-border bg-card/60 px-3 py-2"
            >
              <span className="text-[10px] tracking-wide text-muted-foreground uppercase">
                {item.label}
              </span>
              <span className="font-heading text-sm font-medium tabular-nums">{item.value}</span>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant={activeDeviceId === "all" ? "secondary" : "outline"}
          onClick={() => setSelectedDeviceId("all")}
        >
          All GPUs
        </Button>
        {gpuGroups.map((gpu) => {
          const active = activeDeviceId === gpu.deviceId;
          return (
            <Button
              key={gpu.deviceId}
              type="button"
              size="xs"
              variant={active ? "secondary" : "outline"}
              onClick={() => setSelectedDeviceId(active ? "all" : gpu.deviceId)}
              title={gpu.pciAddress ? `${gpu.label} (${gpu.pciAddress})` : gpu.label}
              className="gap-1.5"
            >
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: gpu.color }}
                aria-hidden
              />
              <span>{gpu.label}</span>
              {gpu.pciAddress && (
                <span className="hidden text-[10px] text-muted-foreground sm:inline">
                  {gpu.pciAddress}
                </span>
              )}
            </Button>
          );
        })}
      </div>

      {groupMode === "metric" && activeDeviceId === "all" ? (
        <div className="flex flex-col gap-5">
          {metricGroups.map((group) => {
            const agg = formatMetricAggregate(group.type, group.items);
            return (
              <div key={group.type} className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-1.5">
                  <h3 className="font-heading text-xs font-medium text-foreground">
                    {group.label}
                  </h3>
                  {agg && (
                    <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                      {agg}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
                  {group.items.map(({ gpu, series: s }) => (
                    <MetricCard
                      key={s.key}
                      series={s}
                      onOpen={onOpen}
                      color={gpu.color}
                      deviceBadge={{
                        label: gpu.label,
                        detail: gpu.pciAddress,
                        color: gpu.color,
                      }}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {visibleGroups.map((gpu) => (
            <div
              key={gpu.deviceId}
              className="flex flex-col gap-3 border-l-2 pl-3"
              style={{ borderLeftColor: gpu.color }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: gpu.color }}
                  aria-hidden
                />
                <h3 className="font-heading text-xs font-semibold tracking-tight">{gpu.label}</h3>
                {gpu.pciAddress && (
                  <Badge variant="outline" className="text-[10px] text-muted-foreground">
                    {gpu.pciAddress}
                  </Badge>
                )}
                <GpuInlineStats gpu={gpu} />
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
                {gpu.series.map((s) => (
                  <MetricCard
                    key={s.key}
                    series={s}
                    onOpen={onOpen}
                    color={gpu.color}
                    deviceBadge={null}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
