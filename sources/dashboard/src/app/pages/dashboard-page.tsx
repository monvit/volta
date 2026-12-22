import { useCallback, useEffect, useMemo, useState } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import {
  fetchAgentMetrics,
  MetricsUnavailableError,
  type Agent,
  type AgentMetricPoint,
} from "@/api/client";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Skeleton } from "@/components/ui/skeleton";
import { GpuSection } from "@/features/metrics/gpu-section";
import { DatabaseDisabledState, OfflineBanner } from "@/features/metrics/history-states";
import { MetricCard, SPARK_POINTS } from "@/features/metrics/metric-card";
import { agentLastSeenMs, historyAnchorMs, isAgentOffline } from "@/lib/agents";
import {
  CATEGORIES,
  formatDbDeviceId,
  getMetricMeta,
  historicalAnalysisSeriesKey,
  historicalSeriesKey,
} from "@/lib/metrics";
import { cn } from "@/lib/utils";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import { useSelectedAgent } from "@/stores/agent-store";
import { useBaseUrl } from "@/stores/connection-store";
import { MAX_POINTS, useSeries, useStreamStatus, type LiveSeries } from "@/stores/metrics-store";
import { useCollapsedCategories, useUiActions } from "@/stores/ui-store";

function groupSeriesByCategory(items: Iterable<LiveSeries>) {
  const byCategory = new Map<string, LiveSeries[]>();
  for (const s of items) {
    const list = byCategory.get(s.category) ?? [];
    list.push(s);
    byCategory.set(s.category, list);
  }
  for (const list of byCategory.values()) {
    list.sort(
      (a, b) =>
        a.label.localeCompare(b.label) || (a.deviceLabel ?? "").localeCompare(b.deviceLabel ?? ""),
    );
  }
  return byCategory;
}

function buildHistoricalSeries(points: readonly AgentMetricPoint[]): LiveSeries[] {
  const buckets = new Map<
    string,
    { type: MetricType; dbDeviceId: string | null; samples: Array<{ tMs: number; value: number }> }
  >();

  for (const p of points) {
    const tMs = Date.parse(p.ts);
    if (!Number.isFinite(tMs) || !Number.isFinite(p.value)) continue;
    const type = p.metric_type as MetricType;
    const dbDeviceId = p.device_id ?? null;
    const key = historicalSeriesKey(type, dbDeviceId);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { type, dbDeviceId, samples: [] };
      buckets.set(key, bucket);
    }
    bucket.samples.push({ tMs, value: p.value });
  }

  const out: LiveSeries[] = [];
  for (const [key, bucket] of buckets) {
    bucket.samples.sort((a, b) => a.tMs - b.tMs);
    const tail =
      bucket.samples.length > MAX_POINTS
        ? bucket.samples.slice(bucket.samples.length - MAX_POINTS)
        : bucket.samples;
    const meta = getMetricMeta(bucket.type);
    const times = tail.map((s) => s.tMs);
    const values = tail.map((s) => s.value);
    out.push({
      key,
      analysisKey: historicalAnalysisSeriesKey(bucket.type, bucket.dbDeviceId),
      type: bucket.type,
      category: meta.category,
      label: meta.label,
      deviceLabel: formatDbDeviceId(bucket.dbDeviceId),
      deviceId: bucket.dbDeviceId && bucket.dbDeviceId !== "" ? bucket.dbDeviceId : "system",
      times,
      values,
      last: values[values.length - 1] ?? Number.NaN,
    });
  }
  return out;
}

export function DashboardPage() {
  const series = useSeries();
  const streamStatus = useStreamStatus();
  const { openDetail } = useUiActions();
  const selectedAgent = useSelectedAgent();

  const grouped = useMemo(() => groupSeriesByCategory(Object.values(series)), [series]);

  if (!selectedAgent) {
    return (
      <EmptyState
        title="No agent selected"
        body="Pick an agent from the sidebar to inspect live or historical metrics."
      />
    );
  }

  if (isAgentOffline(selectedAgent)) {
    return <OfflineAgentDashboard key={selectedAgent.id} agent={selectedAgent} />;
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
    <SeriesGrid
      grouped={grouped}
      onOpen={(key) => openDetail(key, selectedAgent.id, series[key])}
    />
  );
}

/** Fixed overview window, ending at last-seen for an offline agent. Each series keeps its newest 60 samples inside it. */
const RECENT_WINDOW_MS = 60 * 60 * 1000;

function OfflineAgentDashboard({ agent }: { agent: Agent }) {
  const baseUrl = useBaseUrl();
  const { openDetail } = useUiActions();

  const [seriesList, setSeriesList] = useState<LiveSeries[]>([]);
  const [loading, setLoading] = useState(true);
  const [dbDisabled, setDbDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const agentId = agent.id;
  const lastSeenMs = agentLastSeenMs(agent);

  const loadHistory = useCallback(
    async (signal?: AbortSignal) => {
      const to = historyAnchorMs(true, lastSeenMs);
      const from = to - RECENT_WINDOW_MS;

      setLoading(true);
      setError(null);
      setDbDisabled(false);

      try {
        const points = await fetchAgentMetrics(baseUrl, agentId, {
          from: new Date(from).toISOString(),
          to: new Date(to).toISOString(),
          perSeriesLimit: SPARK_POINTS,
          newest: true,
          signal,
        });
        setSeriesList(buildHistoricalSeries(points));
      } catch (err) {
        if (signal?.aborted) return;
        if (err instanceof MetricsUnavailableError) {
          setDbDisabled(true);
          setError(null);
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
        setSeriesList([]);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [agentId, baseUrl, lastSeenMs],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadHistory(controller.signal);
    return () => controller.abort();
  }, [loadHistory, reloadNonce]);

  const seriesByKey = useMemo(() => {
    const map = new Map<string, LiveSeries>();
    for (const s of seriesList) map.set(s.key, s);
    return map;
  }, [seriesList]);

  const grouped = useMemo(() => groupSeriesByCategory(seriesList), [seriesList]);

  if (dbDisabled) {
    return (
      <DatabaseDisabledState
        className="min-h-[65vh]"
        description="Offline agents only expose stored history when database persistence is enabled."
        calloutSuffix="on the server to browse offline agent history."
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <OfflineBanner lastSeenMs={lastSeenMs} />

      {error ? (
        <Callout
          tone="error"
          action={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              Retry
            </Button>
          }
        >
          {error}
        </Callout>
      ) : loading && grouped.size === 0 ? (
        <SkeletonGrid />
      ) : grouped.size === 0 ? (
        <EmptyState
          className="h-auto min-h-[40vh]"
          title="No recent metrics"
          body="Nothing was stored in the hour before this agent was last seen."
        />
      ) : (
        <SeriesGrid
          grouped={grouped}
          onOpen={(key) => openDetail(key, agentId, seriesByKey.get(key))}
        />
      )}
    </div>
  );
}

function SeriesGrid({
  grouped,
  onOpen,
}: {
  grouped: Map<string, LiveSeries[]>;
  onOpen: (key: string) => void;
}) {
  const collapsedCategories = useCollapsedCategories();
  const { toggleCategoryCollapsed } = useUiActions();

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
              onOpen={onOpen}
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
                  <MetricCard key={s.key} series={s} onOpen={onOpen} />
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

function EmptyState({
  title,
  body,
  className,
}: {
  title: string;
  body: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-full min-h-[60vh] flex-col items-center justify-center gap-2 text-center",
        className,
      )}
    >
      <h2 className="font-heading text-sm font-medium">{title}</h2>
      <p className="max-w-md text-xs text-muted-foreground">{body}</p>
    </div>
  );
}
