import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftIcon,
  ArrowsClockwiseIcon,
  ArrowsLeftRightIcon,
  ClockCounterClockwiseIcon,
  PulseIcon,
} from "@phosphor-icons/react";
import {
  fetchAgentMetrics,
  fetchAgentSeries,
  MetricsUnavailableError,
  type Agent,
} from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import {
  DEFAULT_DETAIL_CHART_FILTERS,
  DetailChartFilters,
} from "@/features/metrics/detail-chart-filters";
import { HISTORY_RANGE_PRESETS, HistoryRangeBar } from "@/features/metrics/history-range-bar";
import { DatabaseDisabledState, OfflineBanner } from "@/features/metrics/history-states";
import { LiveChart } from "@/features/metrics/live-chart";
import {
  agentLastSeenMs,
  defaultHistoryRangeForAgent,
  historyAnchorMs,
  isAgentOffline,
} from "@/lib/agents";
import {
  fromDatetimeLocalValue,
  parseMetricPoints,
  toDatetimeLocalValue,
  toRFC3339,
} from "@/lib/compare";
import { indexGpuGroups } from "@/lib/gpu-groups";
import { uniqueLiveSeriesFromDbKeys } from "@/lib/historical-series";
import { CATEGORIES, formatMetricValue, historicalSeriesKey } from "@/lib/metrics";
import { computeStats } from "@/lib/stats";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import { useSelectedAgent } from "@/stores/agent-store";
import { useBaseUrl } from "@/stores/connection-store";
import { useSeries, type LiveSeries } from "@/stores/metrics-store";
import {
  useDetailSeriesAgentId,
  useDetailSeriesKey,
  useDetailSeriesSnapshot,
  useUiActions,
} from "@/stores/ui-store";

type DetailMode = "live" | "history";

const METRICS_LIMIT = 50_000;

function pointMatchesDevice(deviceId: string | null | undefined, seriesDeviceId: string) {
  const id = deviceId ?? "";
  if (seriesDeviceId === "system" || seriesDeviceId === "") {
    return id === "" || id === "system";
  }
  return id === seriesDeviceId;
}

export function DetailPage() {
  const detailSeriesKey = useDetailSeriesKey();
  const detailAgentId = useDetailSeriesAgentId();
  const detailSnapshot = useDetailSeriesSnapshot();
  const liveSeries = useSeries()[detailSeriesKey ?? ""];
  const selectedAgent = useSelectedAgent();
  const { setView } = useUiActions();

  const offline = isAgentOffline(selectedAgent);
  const snapshotMatches =
    offline &&
    detailSnapshot != null &&
    detailSnapshot.key === detailSeriesKey &&
    detailAgentId === selectedAgent?.id;
  const series = liveSeries ?? (snapshotMatches ? detailSnapshot : undefined);

  if (!series || !selectedAgent) {
    return (
      <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
        <p className="text-xs text-muted-foreground">
          {selectedAgent
            ? "This metric is not available in the current view."
            : "No agent selected."}
        </p>
        <Button variant="outline" size="sm" onClick={() => setView("dashboard")}>
          <ArrowLeftIcon /> Back to dashboard
        </Button>
      </div>
    );
  }

  return (
    <DetailPageContent
      key={`${selectedAgent.id}:${series.key}:${offline ? "offline" : "online"}`}
      agent={selectedAgent}
      series={series}
    />
  );
}

function DetailPageContent({ agent, series }: { agent: Agent; series: LiveSeries }) {
  const { setView, openDetail, openCompareMetrics } = useUiActions();
  const liveSeriesMap = useSeries();
  const baseUrl = useBaseUrl();

  const offline = isAgentOffline(agent);
  const initialPreset = offline ? HISTORY_RANGE_PRESETS[1].ms : HISTORY_RANGE_PRESETS[0].ms;
  const initialRange = defaultHistoryRangeForAgent(agent, initialPreset);

  const [chartFilters, setChartFilters] = useState(DEFAULT_DETAIL_CHART_FILTERS);
  const [mode, setMode] = useState<DetailMode>(() => (offline ? "history" : "live"));
  const [historyTimes, setHistoryTimes] = useState<number[]>([]);
  const [historyValues, setHistoryValues] = useState<number[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyDbDisabled, setHistoryDbDisabled] = useState(false);
  const [rangePresetMs, setRangePresetMs] = useState<number>(initialPreset);
  const [fromLocal, setFromLocal] = useState(() => toDatetimeLocalValue(initialRange.from));
  const [toLocal, setToLocal] = useState(() => toDatetimeLocalValue(initialRange.to));
  const [historySeries, setHistorySeries] = useState<LiveSeries[]>([]);

  const metricType = series.type;
  const seriesDeviceId = series.deviceId;
  const agentId = agent.id;
  const lastSeenMs = agentLastSeenMs(agent);

  useEffect(() => {
    if (!offline) {
      setHistorySeries([]);
      return;
    }

    const fromMs = fromDatetimeLocalValue(fromLocal);
    const toMs = fromDatetimeLocalValue(toLocal);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
      setHistorySeries([]);
      return;
    }

    const controller = new AbortController();
    const from = toRFC3339(fromMs);
    const to = toRFC3339(toMs);

    void fetchAgentSeries(baseUrl, agentId, { from, to, signal: controller.signal })
      .then(async (keys) => {
        const lastByKey = new Map<string, number>();
        try {
          const points = await fetchAgentMetrics(baseUrl, agentId, {
            from,
            to,
            metricType,
            perSeriesLimit: 1,
            newest: true,
            signal: controller.signal,
          });
          for (const point of points) {
            lastByKey.set(
              historicalSeriesKey(point.metric_type as MetricType, point.device_id),
              point.value,
            );
          }
        } catch {
          if (controller.signal.aborted) return;
        }
        if (controller.signal.aborted) return;
        const next = uniqueLiveSeriesFromDbKeys(keys).map((item) => ({
          ...item,
          last: lastByKey.get(item.key) ?? (item.key === series.key ? series.last : Number.NaN),
        }));
        if (!next.some((item) => item.key === series.key)) next.push(series);
        setHistorySeries(next);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setHistorySeries([series]);
      });

    return () => controller.abort();
  }, [agentId, baseUrl, fromLocal, metricType, offline, series, toLocal]);

  const allSeries = useMemo(() => {
    if (!offline) return liveSeriesMap;
    const map: Record<string, LiveSeries> = {};
    for (const item of historySeries) map[item.key] = item;
    if (!map[series.key]) map[series.key] = series;
    return map;
  }, [historySeries, liveSeriesMap, offline, series]);

  const gpuGroupByDeviceId = useMemo(() => {
    if (offline && historySeries.length === 0) return new Map();
    return indexGpuGroups(Object.values(allSeries));
  }, [allSeries, historySeries.length, offline]);

  const siblingDevices = useMemo(() => {
    return Object.values(allSeries)
      .filter((s) => s.type === series.type)
      .sort((a, b) => a.deviceId.localeCompare(b.deviceId));
  }, [allSeries, series]);

  const activeGpu = series.category === "gpu" ? gpuGroupByDeviceId.get(series.deviceId) : undefined;

  const effectiveMode: DetailMode = offline ? "history" : mode;

  const loadHistory = useCallback(
    async (signal?: AbortSignal) => {
      const fromMs = fromDatetimeLocalValue(fromLocal);
      const toMs = fromDatetimeLocalValue(toLocal);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
        setHistoryError("Invalid time range");
        return;
      }

      setHistoryLoading(true);
      setHistoryError(null);
      setHistoryDbDisabled(false);

      try {
        const points = await fetchAgentMetrics(baseUrl, agentId, {
          from: new Date(fromMs).toISOString(),
          to: new Date(toMs).toISOString(),
          metricType,
          deviceId: seriesDeviceId,
          limit: METRICS_LIMIT,
          signal,
        });

        const parsed = parseMetricPoints(
          points.filter((p) => pointMatchesDevice(p.device_id, seriesDeviceId)),
        );
        setHistoryTimes(parsed.map((p) => p.tMs));
        setHistoryValues(parsed.map((p) => p.value));
      } catch (err) {
        if (signal?.aborted) return;
        if (err instanceof MetricsUnavailableError) {
          setHistoryDbDisabled(true);
          setHistoryError(null);
        } else {
          setHistoryError(err instanceof Error ? err.message : String(err));
        }
        setHistoryTimes([]);
        setHistoryValues([]);
      } finally {
        if (!signal?.aborted) setHistoryLoading(false);
      }
    },
    [agentId, baseUrl, fromLocal, metricType, seriesDeviceId, toLocal],
  );

  useEffect(() => {
    if (effectiveMode !== "history") return;
    const controller = new AbortController();
    void loadHistory(controller.signal);
    return () => controller.abort();
  }, [effectiveMode, loadHistory]);

  const applyPreset = useCallback(
    (ms: number) => {
      const to = historyAnchorMs(offline, lastSeenMs);
      setRangePresetMs(ms);
      setFromLocal(toDatetimeLocalValue(to - ms));
      setToLocal(toDatetimeLocalValue(to));
    },
    [offline, lastSeenMs],
  );

  const activeValues = effectiveMode === "history" ? historyValues : series.values;
  const stats = useMemo(() => computeStats(activeValues), [activeValues]);

  const category = CATEGORIES.find((c) => c.id === series.category);
  const Icon = category?.icon;
  const fmt = (v: number) => {
    if (!Number.isFinite(v)) return "—";
    const { value, unit } = formatMetricValue(series.type, v);
    return unit ? `${value} ${unit}` : value;
  };

  const historyReady = historyTimes.length > 1;
  const showChart = effectiveMode === "live" || historyReady;
  const showHistoryEmpty =
    effectiveMode === "history" &&
    !historyLoading &&
    !historyDbDisabled &&
    !historyError &&
    !historyReady;
  const showInitialHistoryLoad = effectiveMode === "history" && historyLoading && !historyReady;

  return (
    <div className="flex flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <button
          type="button"
          className="hover:text-foreground"
          onClick={() => setView("dashboard")}
        >
          {offline ? "Agent History" : "Dashboard"}
        </button>
        <span>/</span>
        <span className="text-foreground">{category?.label}</span>
        <span>/</span>
        <span className="text-foreground">{series.label}</span>
        {activeGpu ? (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground/80">
            <span>·</span>
            <span
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: activeGpu.color }}
              aria-hidden
            />
            <span>{activeGpu.label}</span>
            {activeGpu.pciAddress && (
              <span className="text-muted-foreground/60">({activeGpu.pciAddress})</span>
            )}
          </span>
        ) : (
          series.deviceLabel && (
            <span className="text-muted-foreground/70">· {series.deviceLabel}</span>
          )
        )}

        <div className="ml-auto flex items-center gap-1 rounded-none border border-border p-0.5">
          <Button
            type="button"
            variant={effectiveMode === "live" ? "secondary" : "ghost"}
            size="xs"
            disabled={offline}
            title={offline ? "Agent is offline — live streaming unavailable" : "Live stream"}
            onClick={() => setMode("live")}
          >
            <PulseIcon />
            Live
          </Button>
          <Button
            type="button"
            variant={effectiveMode === "history" ? "secondary" : "ghost"}
            size="xs"
            onClick={() => setMode("history")}
          >
            <ClockCounterClockwiseIcon />
            History
          </Button>
        </div>
      </div>

      {offline && !historyDbDisabled && (
        <OfflineBanner lastSeenMs={lastSeenMs} subtitle="Stored history" />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {Icon && <Icon className="size-5 text-muted-foreground" />}
          <h1 className="font-heading text-lg font-medium">{series.label}</h1>
          {activeGpu && (
            <Badge variant="outline" className="gap-1.5 text-[11px]">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: activeGpu.color }}
                aria-hidden
              />
              <span>{activeGpu.label}</span>
              {activeGpu.pciAddress && (
                <span className="text-muted-foreground">{activeGpu.pciAddress}</span>
              )}
            </Badge>
          )}
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => openCompareMetrics(series.analysisKey)}
        >
          <ArrowsLeftRightIcon />
          Compare metrics
        </Button>
      </div>

      {siblingDevices.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[10px] tracking-wide text-muted-foreground uppercase">
            Device
          </span>
          {siblingDevices.map((sibling) => {
            const gpu =
              sibling.category === "gpu" ? gpuGroupByDeviceId.get(sibling.deviceId) : undefined;
            const isActive = sibling.key === series.key;
            return (
              <Button
                key={sibling.key}
                type="button"
                size="xs"
                variant={isActive ? "secondary" : "outline"}
                onClick={() => openDetail(sibling.key, agent.id, sibling)}
                title={gpu?.pciAddress ?? sibling.deviceLabel}
                className="gap-1.5"
              >
                {gpu && (
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: gpu.color }}
                    aria-hidden
                  />
                )}
                <span>{gpu ? gpu.label : (sibling.deviceLabel ?? sibling.deviceId)}</span>
                {gpu?.pciAddress && (
                  <span className="hidden text-[10px] text-muted-foreground sm:inline">
                    {gpu.pciAddress}
                  </span>
                )}
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  · {fmt(sibling.last)}
                </span>
              </Button>
            );
          })}
        </div>
      )}

      {effectiveMode === "history" && historyDbDisabled ? (
        <DatabaseDisabledState
          description={
            offline
              ? "Offline agents only expose stored history when database persistence is enabled."
              : "Enable database persistence on the server to query historical ranges."
          }
          calloutSuffix="on the server to view stored history."
          action={
            offline ? (
              <Button type="button" size="xs" variant="ghost" onClick={() => setView("dashboard")}>
                Back
              </Button>
            ) : (
              <Button type="button" size="xs" variant="ghost" onClick={() => setMode("live")}>
                Switch to Live
              </Button>
            )
          }
        />
      ) : (
        <>
          {effectiveMode === "history" && (
            <HistoryRangeBar
              activePresetMs={rangePresetMs}
              fromLocal={fromLocal}
              toLocal={toLocal}
              loading={historyLoading}
              onSelectPreset={applyPreset}
              onFromChange={(value) => {
                setRangePresetMs(-1);
                setFromLocal(value);
              }}
              onToChange={(value) => {
                setRangePresetMs(-1);
                setToLocal(value);
              }}
              onSubmit={() => {
                if (effectiveMode === "history") void loadHistory();
              }}
            />
          )}

          {historyError && effectiveMode === "history" && (
            <Callout tone="error">{historyError}</Callout>
          )}

          <Card className="gap-0 p-0">
            <DetailChartFilters
              value={chartFilters}
              onChange={setChartFilters}
              trailing={
                showInitialHistoryLoad ? (
                  <span className="text-[10px] text-muted-foreground">Loading history…</span>
                ) : effectiveMode === "history" && historyLoading && historyReady ? (
                  <ArrowsClockwiseIcon
                    className="size-3 animate-spin text-muted-foreground"
                    aria-hidden
                  />
                ) : null
              }
            />
            {showChart ? (
              <LiveChart
                series={series}
                color={activeGpu?.color}
                height={320}
                times={effectiveMode === "history" ? historyTimes : undefined}
                values={effectiveMode === "history" ? historyValues : undefined}
                filters={chartFilters}
              />
            ) : showHistoryEmpty ? (
              <div className="flex h-[320px] items-center justify-center text-xs text-muted-foreground">
                No data in this range
              </div>
            ) : (
              <div className="h-[320px]" />
            )}
          </Card>

          <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3">
            <Stat label={effectiveMode === "live" ? "Current" : "Last"} value={fmt(stats.last)} />
            <Stat label="Min" value={fmt(stats.min)} />
            <Stat label="Max" value={fmt(stats.max)} />
            <Stat label="Mean" value={fmt(stats.mean)} />
            <Stat label="Std Dev" value={fmt(stats.stddev)} />
            <Stat label="Samples" value={String(stats.count)} />
          </div>
          <p className="text-[10px] text-muted-foreground/70">
            {effectiveMode === "live"
              ? "Statistics are computed over the live window buffered since connecting."
              : "Statistics are computed over the loaded history range."}
          </p>
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card size="sm" className="gap-1">
      <span className="px-(--card-spacing) text-[10px] tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      <span className="px-(--card-spacing) font-heading text-base tabular-nums">{value}</span>
    </Card>
  );
}
