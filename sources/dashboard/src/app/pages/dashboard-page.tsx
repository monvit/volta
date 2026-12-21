import { useMemo } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import { Skeleton } from "@/components/ui/skeleton";
import { GpuSection } from "@/features/metrics/gpu-section";
import { MetricCard } from "@/features/metrics/metric-card";
import { CATEGORIES } from "@/lib/metrics";
import { cn } from "@/lib/utils";
import { useSeries, useStreamStatus, type LiveSeries } from "@/stores/metrics-store";
import { useSelectedAgentId } from "@/stores/agent-store";
import { useCollapsedCategories, useUiActions } from "@/stores/ui-store";

export function DashboardPage() {
  const series = useSeries();
  const streamStatus = useStreamStatus();
  const collapsedCategories = useCollapsedCategories();
  const { openDetail, toggleCategoryCollapsed } = useUiActions();
  const selectedAgentId = useSelectedAgentId();

  const grouped = useMemo(() => {
    const byCategory = new Map<string, LiveSeries[]>();
    for (const s of Object.values(series)) {
      const list = byCategory.get(s.category) ?? [];
      list.push(s);
      byCategory.set(s.category, list);
    }
    for (const list of byCategory.values()) {
      list.sort(
        (a, b) =>
          a.label.localeCompare(b.label) ||
          (a.deviceLabel ?? "").localeCompare(b.deviceLabel ?? ""),
      );
    }
    return byCategory;
  }, [series]);

  if (!selectedAgentId) {
    return (
      <EmptyState
        title="No agent selected"
        body="Pick an agent from the sidebar to start streaming live metrics."
      />
    );
  }

  if (grouped.size === 0) {
    return streamStatus === "open" ? (
      <SkeletonGrid />
    ) : (
      <EmptyState
        title="Waiting for data"
        body="Connected — waiting for the agent to emit its first metric batch. Live data appears here as it arrives."
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {CATEGORIES.map((category) => {
        const list = grouped.get(category.id);
        if (!list?.length) return null;
        const collapsed = collapsedCategories.includes(category.id);
        if (category.id === "gpu") {
          return (
            <GpuSection
              key={category.id}
              series={list}
              collapsed={collapsed}
              onToggle={() => toggleCategoryCollapsed(category.id)}
              onOpen={openDetail}
            />
          );
        }
        const Icon = category.icon;
        return (
          <section key={category.id} className="flex flex-col gap-3">
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={() => toggleCategoryCollapsed(category.id)}
              className="-ml-1 flex w-fit cursor-pointer items-center gap-2 px-1 py-0.5 text-left transition-colors hover:bg-muted/50"
            >
              <CaretDownIcon
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground transition-transform",
                  collapsed && "-rotate-90",
                )}
              />
              <Icon className="size-4 text-muted-foreground" />
              <h2 className="font-heading text-sm font-medium">{category.label}</h2>
            </button>
            {!collapsed && (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
                {list.map((s) => (
                  <MetricCard key={s.key} series={s} onOpen={openDetail} />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
      {Array.from({ length: 8 }).map((_, i) => (
        <Skeleton key={i} className="h-36 rounded-none" />
      ))}
    </div>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-2 text-center">
      <h2 className="font-heading text-sm font-medium">{title}</h2>
      <p className="max-w-md text-xs text-muted-foreground">{body}</p>
    </div>
  );
}
