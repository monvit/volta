import { useMemo, useState } from "react";
import { GraphicsCardIcon, RowsIcon, SquaresFourIcon } from "@phosphor-icons/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MetricCard } from "@/features/metrics/metric-card";
import {
  formatGpuTitle,
  GPU_METRIC_TYPE,
  groupGpuByMetric,
  groupGpuSeries,
  summarizeGpuGroups,
  type GpuDeviceGroup,
} from "@/lib/gpu-groups";
import { formatMetricValue } from "@/lib/metrics";
import type { LiveSeries } from "@/stores/metrics-store";
import { useGpuGroupMode, useUiActions } from "@/stores/ui-store";

interface GpuSectionProps {
  series: readonly LiveSeries[];
  onOpen: (key: string) => void;
}

const SUMMARY_METRICS = [
  { field: "powerW", aggField: "totalPowerW", label: "Total Power", type: GPU_METRIC_TYPE.POWER },
  {
    field: "utilizationPct",
    aggField: "avgUtilizationPct",
    label: "Avg Util",
    type: GPU_METRIC_TYPE.UTILIZATION,
  },
  { field: "tempC", aggField: "maxTempC", label: "Peak Temp", type: GPU_METRIC_TYPE.TEMPERATURE },
  {
    field: "vramUsedBytes",
    aggField: "totalVramUsedBytes",
    label: "Total VRAM",
    type: GPU_METRIC_TYPE.VRAM_USED,
  },
] as const;

const UTIL_METRIC_TYPES = new Set<number>([
  GPU_METRIC_TYPE.UTILIZATION,
  GPU_METRIC_TYPE.SHARED_MEMORY_UTILIZATION,
  GPU_METRIC_TYPE.COMPUTE_UNIT_UTILIZATION,
  GPU_METRIC_TYPE.REGISTER_UTILIZATION,
]);

const GROUP_MODES = [
  { mode: "gpu", label: "By GPU", Icon: RowsIcon },
  { mode: "metric", label: "By Metric", Icon: SquaresFourIcon },
] as const;

function fmt(type: number, value: number) {
  const formatted = formatMetricValue(type, value);
  return formatted.unit ? `${formatted.value} ${formatted.unit}` : formatted.value;
}

function formatMetricAggregate(type: number, items: readonly { series: LiveSeries }[]) {
  const finite = items.map((i) => i.series.last).filter(Number.isFinite);
  if (finite.length < 2) return null;

  const sum = () => finite.reduce((acc, v) => acc + v, 0);
  if (type === GPU_METRIC_TYPE.POWER || type === GPU_METRIC_TYPE.VRAM_USED) {
    return `Total ${fmt(type, sum())}`;
  }
  if (type === GPU_METRIC_TYPE.TEMPERATURE) {
    return `Peak ${fmt(type, Math.max(...finite))}`;
  }
  if (UTIL_METRIC_TYPES.has(type)) {
    return `Avg ${fmt(type, sum() / finite.length)}`;
  }
  return null;
}

function GpuInlineStats({ gpu }: { gpu: GpuDeviceGroup<LiveSeries> }) {
  const parts = SUMMARY_METRICS.flatMap(({ field, label, type }) =>
    gpu.summary[field] != null ? [{ key: label, text: fmt(type, gpu.summary[field]) }] : [],
  );
  if (parts.length === 0) return null;
  return (
    <span className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
      {parts.map((part, idx) => (
        <span key={part.key} className="inline-flex items-center gap-2">
          {idx > 0 && <span className="text-border">·</span>}
          <span>{part.text}</span>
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

  // Reset filter to "all" if the selected GPU is no longer present (e.g. agent switched).
  const activeDeviceId =
    selectedDeviceId !== "all" && gpuGroups.some((g) => g.deviceId === selectedDeviceId)
      ? selectedDeviceId
      : "all";

  const visibleGroups = useMemo(
    () =>
      activeDeviceId === "all" ? gpuGroups : gpuGroups.filter((g) => g.deviceId === activeDeviceId),
    [activeDeviceId, gpuGroups],
  );

  const metricGroups = useMemo(() => groupGpuByMetric(visibleGroups), [visibleGroups]);

  if (gpuGroups.length === 0) return null;

  // Single GPU: render cleanly without multi-GPU grouping chrome.
  if (gpuGroups.length === 1) {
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

  const summaryItems = SUMMARY_METRICS.flatMap(({ aggField, label, type }) =>
    aggregate[aggField] != null ? [{ label, value: fmt(type, aggregate[aggField]) }] : [],
  );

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
            {GROUP_MODES.map(({ mode, label, Icon }) => (
              <Button
                key={mode}
                type="button"
                variant={groupMode === mode ? "secondary" : "ghost"}
                size="xs"
                onClick={() => setGpuGroupMode(mode)}
              >
                <Icon />
                {label}
              </Button>
            ))}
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
              title={formatGpuTitle(gpu)}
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
                <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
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
              <div className="grid grid-cols-[repeat(auto-fill,minmax(215px,1fr))] gap-3">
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
