import { useMemo, useState } from "react";
import { CaretDownIcon, GraphicsCardIcon, RowsIcon, SquaresFourIcon } from "@phosphor-icons/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MetricCard } from "@/features/metrics/metric-card";
import { formatGpuTitle, groupGpuByMetric, groupGpuSeries } from "@/lib/gpu-groups";
import { cn } from "@/lib/utils";
import type { LiveSeries } from "@/stores/metrics-store";
import { useCollapsedGpus, useGpuGroupMode, useUiActions } from "@/stores/ui-store";

interface GpuSectionProps {
  series: readonly LiveSeries[];
  collapsed: boolean;
  onToggle: () => void;
  onOpen: (key: string) => void;
}

const GROUP_MODES = [
  { mode: "gpu", label: "By GPU", Icon: RowsIcon },
  { mode: "metric", label: "By Metric", Icon: SquaresFourIcon },
] as const;

export function GpuSection({ series, collapsed, onToggle, onOpen }: GpuSectionProps) {
  const groupMode = useGpuGroupMode();
  const collapsedGpus = useCollapsedGpus();
  const { setGpuGroupMode, toggleGpuCollapsed, expandGpu } = useUiActions();
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("all");

  const gpuGroups = useMemo(() => groupGpuSeries(series), [series]);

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

  const isMultiGpu = gpuGroups.length > 1;

  return (
    <section className={cn("flex flex-col", isMultiGpu ? "gap-4" : "gap-3")}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="-ml-1 flex w-fit cursor-pointer items-center gap-2 px-1 py-0.5 text-left transition-colors hover:bg-muted/50"
        >
          <CaretDownIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
          />
          <GraphicsCardIcon className="size-4 text-muted-foreground" />
          <h2 className="font-heading text-sm font-medium">GPU</h2>
        </button>

        {!collapsed && isMultiGpu && activeDeviceId === "all" && (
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

      {!collapsed &&
        (!isMultiGpu ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
            {gpuGroups[0].series.map((s) => (
              <MetricCard key={s.key} series={s} onOpen={onOpen} />
            ))}
          </div>
        ) : (
          <>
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
                    onClick={() => {
                      if (active) {
                        setSelectedDeviceId("all");
                      } else {
                        expandGpu(gpu.deviceId);
                        setSelectedDeviceId(gpu.deviceId);
                      }
                    }}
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
                {metricGroups.map((group) => (
                  <div key={group.type} className="flex flex-col gap-2.5">
                    <div className="flex items-center gap-2 border-b border-border/70 pb-1.5">
                      <h3 className="font-heading text-xs font-medium text-foreground">
                        {group.label}
                      </h3>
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
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-5">
                {visibleGroups.map((gpu) => {
                  const gpuCollapsed = collapsedGpus.includes(gpu.deviceId);
                  return (
                    <div
                      key={gpu.deviceId}
                      className="flex flex-col gap-3 border-l-2 pl-3"
                      style={{ borderLeftColor: gpu.color }}
                    >
                      <button
                        type="button"
                        aria-expanded={!gpuCollapsed}
                        onClick={() => toggleGpuCollapsed(gpu.deviceId)}
                        className="-ml-1 flex w-fit cursor-pointer items-center gap-2 px-1 py-0.5 text-left transition-colors hover:bg-muted/50"
                      >
                        <CaretDownIcon
                          className={cn(
                            "size-3 shrink-0 text-muted-foreground transition-transform",
                            gpuCollapsed && "-rotate-90",
                          )}
                        />
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: gpu.color }}
                          aria-hidden
                        />
                        <h3 className="font-heading text-xs font-semibold tracking-tight">
                          {gpu.label}
                        </h3>
                        {gpu.pciAddress && (
                          <Badge variant="outline" className="text-[10px] text-muted-foreground">
                            {gpu.pciAddress}
                          </Badge>
                        )}
                      </button>
                      {!gpuCollapsed && (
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
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ))}
    </section>
  );
}
