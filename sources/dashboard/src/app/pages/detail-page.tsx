import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowLeftIcon,
  ArrowsClockwiseIcon,
  ArrowsLeftRightIcon,
  ClockCounterClockwiseIcon,
  PulseIcon,
} from "@phosphor-icons/react";
import { fetchAgentMetrics, MetricsUnavailableError } from "@/api/client";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DEFAULT_DETAIL_CHART_FILTERS,
  DetailChartFilters,
} from "@/features/metrics/detail-chart-filters";
import { LiveChart } from "@/features/metrics/live-chart";
import { toDatetimeLocalValue, fromDatetimeLocalValue } from "@/lib/compare";
import { groupGpuSeries } from "@/lib/gpu-groups";
import { CATEGORIES, formatMetricValue } from "@/lib/metrics";
import { computeStats } from "@/lib/stats";
import { useSelectedAgentId } from "@/stores/agent-store";
import { useBaseUrl } from "@/stores/connection-store";
import { useSeries } from "@/stores/metrics-store";
import { useDetailSeriesKey, useUiActions } from "@/stores/ui-store";

type DetailMode = "live" | "history";

const RANGE_PRESETS = [
  { label: "15m", ms: 15 * 60_000 },
  { label: "1h", ms: 60 * 60_000 },
  { label: "6h", ms: 6 * 60 * 60_000 },
  { label: "24h", ms: 24 * 60 * 60_000 },
] as const;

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
  const { setView, openDetail, openCompareMetrics } = useUiActions();
  const allSeries = useSeries();
  const series = allSeries[detailSeriesKey ?? ""];
  const metricType = series?.type;
  const seriesDeviceId = series?.deviceId ?? "system";
  const baseUrl = useBaseUrl();
  const agentId = useSelectedAgentId();

  const gpuGroupByDeviceId = useMemo(() => {
    const gpuSeries = Object.values(allSeries).filter((s) => s.category === "gpu");
    return new Map(groupGpuSeries(gpuSeries).map((g) => [g.deviceId, g]));
  }, [allSeries]);

  const siblingDevices = useMemo(() => {
    if (!series) return [];
    return Object.values(allSeries)
      .filter((s) => s.type === series.type)
      .sort((a, b) => a.deviceId.localeCompare(b.deviceId));
  }, [allSeries, series]);

  const activeGpu = series?.category === "gpu" ? gpuGroupByDeviceId.get(series.deviceId) : undefined;

  const [chartFilters, setChartFilters] = useState(DEFAULT_DETAIL_CHART_FILTERS);
  const [mode, setMode] = useState<DetailMode>("live");
  const [historyTimes, setHistoryTimes] = useState<number[]>([]);
  const [historyValues, setHistoryValues] = useState<number[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyDbDisabled, setHistoryDbDisabled] = useState(false);
  const [rangePresetMs, setRangePresetMs] = useState<number>(RANGE_PRESETS[0].ms);
  const [fromLocal, setFromLocal] = useState(() =>
    toDatetimeLocalValue(Date.now() - RANGE_PRESETS[0].ms),
  );
  const [toLocal, setToLocal] = useState(() => toDatetimeLocalValue(Date.now()));

  const loadHistory = useCallback(
    async (signal?: AbortSignal) => {
      if (metricType == null || !agentId) return;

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

        const filtered = points.filter((p) => pointMatchesDevice(p.device_id, seriesDeviceId));
        const parsed = filtered
          .map((p) => ({ tMs: Date.parse(p.ts), value: p.value }))
          .filter((p) => Number.isFinite(p.tMs) && Number.isFinite(p.value))
          .sort((a, b) => a.tMs - b.tMs);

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
    if (mode !== "history" || metricType == null || !agentId) return;
    const controller = new AbortController();
    void loadHistory(controller.signal);
    return () => controller.abort();
  }, [mode, loadHistory, metricType, agentId, baseUrl, fromLocal, toLocal, seriesDeviceId]);

  const applyPreset = useCallback((ms: number) => {
    const now = Date.now();
    setRangePresetMs(ms);
    setFromLocal(toDatetimeLocalValue(now - ms));
    setToLocal(toDatetimeLocalValue(now));
  }, []);

  const onRangeFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === "history") void loadHistory();
  };

  const liveValues = series?.values;
  const stats = useMemo(
    () => computeStats(mode === "history" ? historyValues : (liveValues ?? [])),
    [historyValues, liveValues, mode],
  );

  if (!series) {
    return (
      <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
        <p className="text-xs text-muted-foreground">
          This metric is no longer in the live window.
        </p>
        <Button variant="outline" size="sm" onClick={() => setView("dashboard")}>
          <ArrowLeftIcon /> Back to dashboard
        </Button>
      </div>
    );
  }

  const category = CATEGORIES.find((c) => c.id === series.category);
  const Icon = category?.icon;
  const fmt = (v: number) => {
    if (!Number.isFinite(v)) return "—";
    const { value, unit } = formatMetricValue(series.type, v);
    return unit ? `${value} ${unit}` : value;
  };

  const historyReady = historyTimes.length > 1;
  const showHistoryChart = mode === "live" || historyReady;
  const showHistoryEmpty =
    mode === "history" && !historyLoading && !historyDbDisabled && !historyError && !historyReady;
  const showInitialHistoryLoad = mode === "history" && historyLoading && !historyReady;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <button
          type="button"
          className="hover:text-foreground"
          onClick={() => setView("dashboard")}
        >
          Dashboard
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
            variant={mode === "live" ? "secondary" : "ghost"}
            size="xs"
            onClick={() => setMode("live")}
          >
            <PulseIcon />
            Live
          </Button>
          <Button
            type="button"
            variant={mode === "history" ? "secondary" : "ghost"}
            size="xs"
            onClick={() => setMode("history")}
          >
            <ClockCounterClockwiseIcon />
            History
          </Button>
        </div>
      </div>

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
                onClick={() => openDetail(sibling.key)}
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

      {mode === "history" && (
        <form
          onSubmit={onRangeFormSubmit}
          className="flex flex-wrap items-end gap-2 rounded-none border border-border bg-muted/20 p-3"
        >
          <div className="flex flex-wrap gap-1">
            {RANGE_PRESETS.map(({ label, ms }) => (
              <Button
                key={label}
                type="button"
                variant={rangePresetMs === ms ? "secondary" : "outline"}
                size="xs"
                onClick={() => applyPreset(ms)}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="flex flex-col gap-1">
            <Label className="text-[10px] text-muted-foreground">From</Label>
            <Input
              type="datetime-local"
              value={fromLocal}
              onChange={(e) => {
                setRangePresetMs(-1);
                setFromLocal(e.target.value);
              }}
              className="h-7 w-44 font-mono text-[11px]"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label className="text-[10px] text-muted-foreground">To</Label>
            <Input
              type="datetime-local"
              value={toLocal}
              onChange={(e) => {
                setRangePresetMs(-1);
                setToLocal(e.target.value);
              }}
              className="h-7 w-44 font-mono text-[11px]"
            />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={historyLoading}>
            <ArrowsClockwiseIcon className={historyLoading ? "animate-spin" : undefined} />
            Refresh
          </Button>
        </form>
      )}

      {historyDbDisabled && mode === "history" && (
        <Alert variant="warning">
          <AlertDescription>Historical database is not enabled on this server</AlertDescription>
          <AlertAction>
            <Button type="button" size="xs" variant="outline" onClick={() => setMode("live")}>
              Switch to Live
            </Button>
          </AlertAction>
        </Alert>
      )}

      {historyError && mode === "history" && !historyDbDisabled && (
        <Alert variant="destructive">
          <AlertDescription>{historyError}</AlertDescription>
        </Alert>
      )}

      <Card className="gap-0 p-0">
        <DetailChartFilters
          value={chartFilters}
          onChange={setChartFilters}
          trailing={
            showInitialHistoryLoad ? (
              <span className="text-[10px] text-muted-foreground">Loading history…</span>
            ) : mode === "history" && historyLoading && historyReady ? (
              <ArrowsClockwiseIcon
                className="size-3 animate-spin text-muted-foreground"
                aria-hidden
              />
            ) : null
          }
        />
        {showHistoryChart ? (
          <LiveChart
            series={series}
            color={activeGpu?.color}
            height={320}
            times={mode === "history" ? historyTimes : undefined}
            values={mode === "history" ? historyValues : undefined}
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
        <Stat label="Current" value={fmt(stats.last)} />
        <Stat label="Min" value={fmt(stats.min)} />
        <Stat label="Max" value={fmt(stats.max)} />
        <Stat label="Mean" value={fmt(stats.mean)} />
        <Stat label="Std Dev" value={fmt(stats.stddev)} />
        <Stat label="Samples" value={String(stats.count)} />
      </div>
      <p className="text-[10px] text-muted-foreground/70">
        {mode === "live"
          ? "Statistics are computed over the live window buffered since connecting."
          : "Statistics are computed over the loaded history range."}
      </p>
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
