import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowsLeftRightIcon, ChartLineIcon, DatabaseIcon, UsersIcon } from "@phosphor-icons/react";
import {
  fetchAgentMetrics,
  fetchAgentSeries,
  fetchAnalysisReport,
  MetricsUnavailableError,
  runAnalysis,
} from "@/api/client";
import { AnalysisResultsPanel, type AnalysisRun } from "@/components/charts/analysis-results-panel";
import { ComparisonChart } from "@/components/charts/comparison-chart";
import { StatusDot } from "@/components/status-dot";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AgentSelect } from "@/features/agents/agent-select";
import { MultiMetricAnalysis } from "@/features/analysis/multi-metric-analysis";
import {
  agentHasFriendlyName,
  agentLastSeenMs,
  agentTooltip,
  disambiguatedAgentLabels,
  historyAnchorMs,
  isAgentOffline,
  isAgentOnline,
  multiAgentHistoryAnchorMs,
} from "@/lib/agents";
import {
  buildEnergyBaselines,
  downloadAnalysisReport,
  formatAnalysisDeviceId,
} from "@/lib/analysis";
import {
  alignOnX,
  COMMON_COMPARE_METRICS,
  COMPARISON_COLORS,
  fromDatetimeLocalValue,
  toDatetimeLocalValue,
  toRelativeElapsed,
  toRFC3339,
} from "@/lib/compare";
import {
  analysisReportFilename,
  attachDeltaAgainstBaseline,
  buildComparePayload,
  comparisonPayload,
  finiteRange,
  groupMetricPointsByDevice,
  multiWindowFromPreset,
  presetTimeShift,
  presetTodayVsYesterday,
  WINDOW_MS,
  windowRangeMs,
} from "@/lib/compare-runs";
import { formatGpuTitle, indexGpuGroups } from "@/lib/gpu-groups";
import { uniqueLiveSeriesFromDbKeys } from "@/lib/historical-series";
import { formatMetricValue, getMetricMeta, isPowerMetric } from "@/lib/metrics";
import { cn } from "@/lib/utils";
import { MetricType } from "@/proto/gen/types/metric_pb";
import { useAgents, useSelectedAgentId } from "@/stores/agent-store";
import { useBaseUrl } from "@/stores/connection-store";
import { useSeries, type LiveSeries } from "@/stores/metrics-store";
import { useCompareInitialSeriesKey, useCompareMode, useUiActions } from "@/stores/ui-store";

type MultiWindowPreset = "15m" | "1h" | "6h" | "custom";

const METRICS_LIMIT = 50_000;

interface OverlayWindow {
  agentId: string;
  from: number;
  to: number;
  label: string;
  color: string;
  deviceId?: string;
}

function DateRangeFields({
  from,
  to,
  onFrom,
  onTo,
}: {
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="flex flex-col gap-1">
        <Label className="text-[10px]">From</Label>
        <Input
          type="datetime-local"
          className="text-xs"
          value={from}
          onChange={(e) => onFrom(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label className="text-[10px]">To</Label>
        <Input
          type="datetime-local"
          className="text-xs"
          value={to}
          onChange={(e) => onTo(e.target.value)}
        />
      </div>
    </div>
  );
}

export function ComparePage() {
  const baseUrl = useBaseUrl();
  const agents = useAgents();
  const selectedAgentId = useSelectedAgentId();
  const liveSeries = useSeries();
  const mode = useCompareMode();
  const compareInitialSeriesKey = useCompareInitialSeriesKey();
  const { setCompareMode } = useUiActions();

  const [metricType, setMetricType] = useState<MetricType>(MetricType.CPU_POWER_PACKAGE);
  const [agentId, setAgentId] = useState<string>(selectedAgentId ?? "");
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [multiAgents, setMultiAgents] = useState<string[]>(() =>
    agents.slice(0, 2).map((a) => a.id),
  );
  const [multiPreset, setMultiPreset] = useState<MultiWindowPreset>("1h");

  const [initialWindows] = useState(() => {
    const initialMultiIds = agents.slice(0, 2).map((a) => a.id);
    const multiRange = windowRangeMs(
      WINDOW_MS["1h"],
      multiAgentHistoryAnchorMs(agents, initialMultiIds),
    );
    const initialAgent = agents.find((a) => a.id === (selectedAgentId ?? "")) ?? null;
    const shiftRange = presetTimeShift(
      WINDOW_MS["15m"],
      historyAnchorMs(isAgentOffline(initialAgent), agentLastSeenMs(initialAgent)),
    );
    return { multiRange, shiftRange };
  });

  const [customFrom, setCustomFrom] = useState(() =>
    toDatetimeLocalValue(initialWindows.multiRange.from),
  );
  const [customTo, setCustomTo] = useState(() =>
    toDatetimeLocalValue(initialWindows.multiRange.to),
  );

  const [winAFrom, setWinAFrom] = useState(() =>
    toDatetimeLocalValue(initialWindows.shiftRange.a.from),
  );
  const [winATo, setWinATo] = useState(() => toDatetimeLocalValue(initialWindows.shiftRange.a.to));
  const [winBFrom, setWinBFrom] = useState(() =>
    toDatetimeLocalValue(initialWindows.shiftRange.b.from),
  );
  const [winBTo, setWinBTo] = useState(() => toDatetimeLocalValue(initialWindows.shiftRange.b.to));

  const [loading, setLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [dbNotice, setDbNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [sigma, setSigma] = useState(3);
  const [kText, setKText] = useState("2");
  const [analysisRuns, setAnalysisRuns] = useState<AnalysisRun[]>([]);
  const [submittedSigma, setSubmittedSigma] = useState(3);
  const [submittedK, setSubmittedK] = useState<number | undefined>(undefined);
  const [submittedShowEds, setSubmittedShowEds] = useState(false);

  const [chartX, setChartX] = useState<number[]>([]);
  const [chartSeries, setChartSeries] = useState<
    { label: string; color: string; values: (number | null)[] }[]
  >([]);
  const [loadedMetric, setLoadedMetric] = useState<MetricType | null>(null);
  const [timeAxis, setTimeAxis] = useState(false);
  const [offlineSeries, setOfflineSeries] = useState<LiveSeries[]>([]);
  const [offlineSeriesLoading, setOfflineSeriesLoading] = useState(false);

  const isPower = isPowerMetric(metricType);
  const showKInput = mode === "time-shift" && isPower;
  const kValue = Number(kText);
  const kValid = !showKInput || (Number.isFinite(kValue) && kValue > 1);
  const sigmaValid = Number.isFinite(sigma) && sigma > 0;
  const optionsValid = sigmaValid && kValid;

  const selectedTimeShiftAgent = useMemo(
    () => agents.find((a) => a.id === agentId) ?? null,
    [agents, agentId],
  );
  const timeShiftOffline = mode === "time-shift" && isAgentOffline(selectedTimeShiftAgent);

  useEffect(() => {
    if (!timeShiftOffline || !agentId) {
      setOfflineSeries([]);
      setOfflineSeriesLoading(false);
      return;
    }

    const aFrom = fromDatetimeLocalValue(winAFrom);
    const aTo = fromDatetimeLocalValue(winATo);
    const bFrom = fromDatetimeLocalValue(winBFrom);
    const bTo = fromDatetimeLocalValue(winBTo);
    const from = Math.min(aFrom, bFrom);
    const to = Math.max(aTo, bTo);
    if (![aFrom, aTo, bFrom, bTo, from, to].every(Number.isFinite) || from >= to) {
      setOfflineSeries([]);
      setOfflineSeriesLoading(false);
      return;
    }

    const controller = new AbortController();
    setOfflineSeriesLoading(true);
    void fetchAgentSeries(baseUrl, agentId, {
      from: toRFC3339(from),
      to: toRFC3339(to),
      signal: controller.signal,
    })
      .then((series) => {
        setOfflineSeries(uniqueLiveSeriesFromDbKeys(series));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOfflineSeries([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setOfflineSeriesLoading(false);
      });

    return () => controller.abort();
  }, [agentId, baseUrl, timeShiftOffline, winAFrom, winATo, winBFrom, winBTo]);

  const seriesForDevices = useMemo(
    () => (timeShiftOffline ? offlineSeries : Object.values(liveSeries)),
    [liveSeries, offlineSeries, timeShiftOffline],
  );
  const gpuByDeviceId = useMemo(() => indexGpuGroups(seriesForDevices), [seriesForDevices]);

  const formatDeviceTag = useCallback(
    (deviceId: string, fallback?: string) => {
      const gpu = gpuByDeviceId.get(deviceId);
      return (
        (gpu && formatGpuTitle(gpu)) ?? formatAnalysisDeviceId(deviceId) ?? fallback ?? deviceId
      );
    },
    [gpuByDeviceId],
  );

  const deviceOptions = useMemo(() => {
    if (!timeShiftOffline && agentId !== selectedAgentId) return [];
    const devices = new Map<string, string>();
    for (const s of seriesForDevices) {
      if (s.type !== metricType || devices.has(s.deviceId)) continue;
      devices.set(s.deviceId, formatDeviceTag(s.deviceId, s.deviceLabel));
    }
    return [...devices.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, label]) => ({ value, label }));
  }, [agentId, formatDeviceTag, metricType, selectedAgentId, seriesForDevices, timeShiftOffline]);

  const showDeviceSelect = mode === "time-shift" && deviceOptions.length > 1;
  const activeDeviceId = deviceOptions.some((d) => d.value === selectedDeviceId)
    ? selectedDeviceId
    : (deviceOptions[0]?.value ?? "");
  const deviceFilter = deviceOptions.length > 1 && activeDeviceId ? activeDeviceId : undefined;
  const agentLabels = useMemo(() => disambiguatedAgentLabels(agents), [agents]);

  const timeShiftAnchorNow = useCallback(
    (target = selectedTimeShiftAgent) =>
      historyAnchorMs(isAgentOffline(target), agentLastSeenMs(target)),
    [selectedTimeShiftAgent],
  );

  const multiAgentAnchorNow = useCallback(
    () => multiAgentHistoryAnchorMs(agents, multiAgents),
    [agents, multiAgents],
  );

  const applyTimeShiftRange = useCallback(
    (range: { a: { from: number; to: number }; b: { from: number; to: number } }) => {
      setWinAFrom(toDatetimeLocalValue(range.a.from));
      setWinATo(toDatetimeLocalValue(range.a.to));
      setWinBFrom(toDatetimeLocalValue(range.b.from));
      setWinBTo(toDatetimeLocalValue(range.b.to));
    },
    [],
  );

  useEffect(() => {
    if (!selectedAgentId || agentId) return;
    setAgentId(selectedAgentId);
    const nextAgent = agents.find((a) => a.id === selectedAgentId) ?? null;
    if (isAgentOffline(nextAgent)) {
      applyTimeShiftRange(presetTimeShift(WINDOW_MS["15m"], timeShiftAnchorNow(nextAgent)));
    }
  }, [selectedAgentId, agentId, agents, applyTimeShiftRange, timeShiftAnchorNow]);

  useEffect(() => {
    setChartX([]);
    setChartSeries([]);
    setLoadedMetric(null);
    setAnalysisRuns([]);
    setError(null);
    setAnalysisError(null);
    setDbNotice(null);
  }, [mode]);

  useEffect(() => {
    setMultiAgents((prev) => {
      const valid = prev.filter((id) => agents.some((a) => a.id === id));
      if (valid.length >= 2) return valid;
      const fill = agents.map((a) => a.id).filter((id) => !valid.includes(id));
      return [...valid, ...fill].slice(0, Math.max(2, valid.length));
    });
  }, [agents]);

  const metricOptions = useMemo(() => {
    const types = new Set<number>(COMMON_COMPARE_METRICS);
    for (const s of Object.values(liveSeries)) types.add(s.type);
    for (const s of offlineSeries) types.add(s.type);
    return [...types].sort((a, b) => a - b);
  }, [liveSeries, offlineSeries]);

  const metricItems = useMemo(
    () =>
      metricOptions.map((type) => {
        const meta = getMetricMeta(type as MetricType);
        return {
          value: type,
          label: `${meta.category.toUpperCase()} · ${meta.label}`,
        };
      }),
    [metricOptions],
  );

  const activeMetric = loadedMetric ?? metricType;
  const formatValue = useCallback(
    (v: number) => {
      const { value, unit } = formatMetricValue(activeMetric, v);
      return unit ? `${value} ${unit}` : value;
    },
    [activeMetric],
  );

  const clearResults = useCallback(() => {
    setChartX([]);
    setChartSeries([]);
    setLoadedMetric(null);
    setAnalysisRuns([]);
  }, []);

  const toggleMultiAgent = (id: string) => {
    setMultiAgents((prev) => {
      if (prev.includes(id)) {
        const next = prev.filter((x) => x !== id);
        return next.length >= 2 ? next : prev;
      }
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  };

  const runOverlay = useCallback(
    async (spec: {
      windows: OverlayWindow[];
      align: "elapsed" | "clock";
      edsK?: number;
      sequential: boolean;
      shortMessage: string;
    }) => {
      setLoading(true);
      setError(null);
      setAnalysisError(null);
      setDbNotice(null);
      setAnalysisRuns([]);

      const analysisPromise: Promise<
        { ok: true; runs: AnalysisRun[] } | { ok: false; message: string }
      > = (async () => {
        try {
          const results = [];
          if (spec.sequential) {
            const [firstWindow, ...rest] = spec.windows;
            const first = await runAnalysis(
              baseUrl,
              firstWindow.agentId,
              comparisonPayload(
                firstWindow.from,
                firstWindow.to,
                metricType,
                sigma,
                "baseline",
                spec.edsK,
                undefined,
                firstWindow.deviceId,
              ),
            );
            results.push(first);
            const baselines =
              spec.edsK != null ? buildEnergyBaselines(first.energy_delays) : undefined;
            for (const window of rest) {
              results.push(
                await runAnalysis(
                  baseUrl,
                  window.agentId,
                  comparisonPayload(
                    window.from,
                    window.to,
                    metricType,
                    sigma,
                    "comparison",
                    spec.edsK,
                    baselines,
                    window.deviceId,
                  ),
                ),
              );
            }
          } else {
            results.push(
              ...(await Promise.all(
                spec.windows.map((window) =>
                  runAnalysis(
                    baseUrl,
                    window.agentId,
                    buildComparePayload(
                      window.from,
                      window.to,
                      metricType,
                      sigma,
                      undefined,
                      undefined,
                      window.deviceId,
                    ),
                  ),
                ),
              )),
            );
          }
          return {
            ok: true as const,
            runs: attachDeltaAgainstBaseline(
              results.map((result, index) => ({
                label: spec.windows[index].label,
                color: spec.windows[index].color,
                result,
              })),
            ),
          };
        } catch (err) {
          return { ok: false as const, message: err instanceof Error ? err.message : String(err) };
        }
      })();

      try {
        const points = await Promise.all(
          spec.windows.map((window) =>
            fetchAgentMetrics(baseUrl, window.agentId, {
              from: toRFC3339(window.from),
              to: toRFC3339(window.to),
              metricType,
              deviceId: window.deviceId,
              limit: METRICS_LIMIT,
            }),
          ),
        );

        const groupedByWindow = points.map((windowPoints) =>
          groupMetricPointsByDevice(windowPoints).filter((g) => g.points.length >= 2),
        );
        if (groupedByWindow.some((groups) => groups.length === 0)) {
          setError(spec.shortMessage);
          clearResults();
          await analysisPromise;
          return;
        }

        const hasMultiDevice = groupedByWindow.some((groups) => groups.length > 1);
        const expanded = groupedByWindow.flatMap((groups, winIndex) => {
          const window = spec.windows[winIndex];
          return groups.map((group) => ({
            label: hasMultiDevice
              ? `${window.label} · ${formatDeviceTag(group.deviceId)}`
              : window.label,
            color: window.color,
            slice:
              spec.align === "elapsed"
                ? toRelativeElapsed(group.points, window.from)
                : {
                    xs: group.points.map((point) => point.tMs / 1000),
                    ys: group.points.map((point) => point.value),
                  },
          }));
        });

        const aligned = alignOnX(expanded.map((entry) => entry.slice));
        setChartX(aligned.x);
        setChartSeries(
          aligned.ys.map((values, index) => ({
            label: expanded[index].label,
            color: hasMultiDevice
              ? COMPARISON_COLORS[index % COMPARISON_COLORS.length]
              : expanded[index].color,
            values,
          })),
        );
        setLoadedMetric(metricType);
        setTimeAxis(spec.align === "clock");

        const outcome = await analysisPromise;
        if (outcome.ok) {
          setAnalysisRuns(outcome.runs);
          setSubmittedSigma(sigma);
          setSubmittedK(spec.edsK);
          setSubmittedShowEds(spec.edsK != null);
        } else {
          setAnalysisError(outcome.message);
        }
      } catch (err) {
        if (err instanceof MetricsUnavailableError) {
          setDbNotice(err.message);
        } else {
          setError(err instanceof Error ? err.message : String(err));
        }
        clearResults();
      } finally {
        setLoading(false);
      }
    },
    [baseUrl, clearResults, formatDeviceTag, metricType, sigma],
  );

  const runTimeShiftCompareAndAnalyze = useCallback(async () => {
    if (loading || reportLoading) return;
    if (!optionsValid) {
      setError(
        showKInput
          ? "Sigma must be greater than 0 and k must be greater than 1."
          : "Sigma must be greater than 0.",
      );
      return;
    }
    if (!agentId) {
      setError("Select an agent.");
      return;
    }
    const a = finiteRange(fromDatetimeLocalValue(winAFrom), fromDatetimeLocalValue(winATo));
    const b = finiteRange(fromDatetimeLocalValue(winBFrom), fromDatetimeLocalValue(winBTo));
    if (!a || !b) {
      setError("Check window A/B date ranges.");
      return;
    }
    await runOverlay({
      windows: [
        {
          agentId,
          from: a.from,
          to: a.to,
          label: "Window A (Baseline)",
          color: COMPARISON_COLORS[0],
          deviceId: deviceFilter,
        },
        {
          agentId,
          from: b.from,
          to: b.to,
          label: "Window B (Comparison)",
          color: COMPARISON_COLORS[1],
          deviceId: deviceFilter,
        },
      ],
      align: "elapsed",
      edsK: isPower ? kValue : undefined,
      sequential: true,
      shortMessage: "Not enough samples in one or both windows.",
    });
  }, [
    loading,
    reportLoading,
    optionsValid,
    showKInput,
    agentId,
    winAFrom,
    winATo,
    winBFrom,
    winBTo,
    deviceFilter,
    isPower,
    kValue,
    runOverlay,
  ]);

  const runMultiAgentOverlayAndAnalyze = useCallback(async () => {
    if (loading || reportLoading) return;
    if (!sigmaValid) {
      setError("Sigma must be greater than 0.");
      return;
    }
    if (multiAgents.length < 2 || multiAgents.length > 4) {
      setError("Select 2–4 agents.");
      return;
    }
    const range = multiWindowFromPreset(
      multiPreset,
      finiteRange(fromDatetimeLocalValue(customFrom), fromDatetimeLocalValue(customTo)),
      multiAgentAnchorNow(),
    );
    if (!range) {
      setError("Invalid custom time window.");
      return;
    }

    await runOverlay({
      windows: multiAgents.map((id, index) => ({
        agentId: id,
        from: range.from,
        to: range.to,
        label: agentLabels.get(id) ?? id,
        color: COMPARISON_COLORS[index % COMPARISON_COLORS.length],
      })),
      align: "clock",
      sequential: false,
      shortMessage: "Not enough samples for one or more agents.",
    });
  }, [
    loading,
    reportLoading,
    sigmaValid,
    multiAgents,
    multiPreset,
    customFrom,
    customTo,
    multiAgentAnchorNow,
    agentLabels,
    runOverlay,
  ]);

  const onReportClick = useCallback(async () => {
    if (loading || reportLoading || !optionsValid) return;

    setReportLoading(true);
    setAnalysisError(null);
    setError(null);

    try {
      if (mode === "time-shift") {
        if (!agentId) {
          setAnalysisError("Select an agent.");
          return;
        }
        const a = finiteRange(fromDatetimeLocalValue(winAFrom), fromDatetimeLocalValue(winATo));
        const b = finiteRange(fromDatetimeLocalValue(winBFrom), fromDatetimeLocalValue(winBTo));
        if (!a || !b) {
          setAnalysisError("Check window A/B date ranges.");
          return;
        }

        const edsK = isPower ? kValue : undefined;
        const baselinePayload = comparisonPayload(
          a.from,
          a.to,
          metricType,
          sigma,
          "baseline",
          edsK,
          undefined,
          deviceFilter,
        );
        const baselines = isPower
          ? buildEnergyBaselines(
              (await runAnalysis(baseUrl, agentId, baselinePayload)).energy_delays,
            )
          : undefined;
        const agentLabel = agentLabels.get(agentId) ?? agentId;
        const reports = [
          { label: `${agentLabel} Window A (Baseline)`, payload: baselinePayload },
          {
            label: `${agentLabel} Window B (Comparison)`,
            payload: comparisonPayload(
              b.from,
              b.to,
              metricType,
              sigma,
              "comparison",
              edsK,
              baselines,
              deviceFilter,
            ),
          },
        ];
        const blobs = await Promise.all(
          reports.map((report) => fetchAnalysisReport(baseUrl, agentId, report.payload)),
        );
        reports.forEach((report, index) => {
          downloadAnalysisReport(blobs[index], analysisReportFilename(report.label));
        });
      } else if (mode === "multi-agent") {
        if (multiAgents.length < 2 || multiAgents.length > 4) {
          setAnalysisError("Select 2–4 agents.");
          return;
        }
        const range = multiWindowFromPreset(
          multiPreset,
          finiteRange(fromDatetimeLocalValue(customFrom), fromDatetimeLocalValue(customTo)),
          multiAgentAnchorNow(),
        );
        if (!range) {
          setAnalysisError("Invalid custom time window.");
          return;
        }
        const reports = await Promise.all(
          multiAgents.map(async (id) => ({
            label: agentLabels.get(id) ?? id,
            blob: await fetchAnalysisReport(
              baseUrl,
              id,
              buildComparePayload(range.from, range.to, metricType, sigma),
            ),
          })),
        );
        for (const report of reports) {
          downloadAnalysisReport(report.blob, analysisReportFilename(report.label));
        }
      }
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : String(err));
    } finally {
      setReportLoading(false);
    }
  }, [
    loading,
    reportLoading,
    optionsValid,
    mode,
    agentId,
    winAFrom,
    winATo,
    winBFrom,
    winBTo,
    deviceFilter,
    isPower,
    kValue,
    baseUrl,
    metricType,
    sigma,
    multiAgents,
    multiPreset,
    customFrom,
    customTo,
    agentLabels,
    multiAgentAnchorNow,
  ]);

  const metricLabel = getMetricMeta(metricType).label;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <ArrowsLeftRightIcon className="size-5 text-muted-foreground" />
        <h1 className="font-heading text-lg font-medium">Analyze</h1>
        {mode !== "multi-metric" && (
          <Badge variant="outline" className="font-mono text-[10px]">
            {metricLabel}
          </Badge>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={mode === "time-shift" ? "secondary" : "outline"}
          onClick={() => setCompareMode("time-shift")}
        >
          <DatabaseIcon className="size-4" />
          Time-Shift Overlay
        </Button>
        <Button
          size="sm"
          variant={mode === "multi-agent" ? "secondary" : "outline"}
          onClick={() => setCompareMode("multi-agent")}
        >
          <UsersIcon className="size-4" />
          Multi-Agent Overlay
        </Button>
        <Button
          size="sm"
          variant={mode === "multi-metric" ? "secondary" : "outline"}
          onClick={() => setCompareMode("multi-metric")}
        >
          <ChartLineIcon className="size-4" />
          Compare Metrics
        </Button>
      </div>

      {mode === "multi-metric" ? (
        <MultiMetricAnalysis initialSeriesKey={compareInitialSeriesKey} />
      ) : (
        <>
          <Card className="gap-4 p-4">
            <div
              className={
                showDeviceSelect && showKInput
                  ? "grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
                  : "grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
              }
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="compare-metric">Metric</Label>
                <Select
                  value={metricType}
                  items={metricItems}
                  onValueChange={(value) => {
                    if (value != null) setMetricType(value);
                  }}
                >
                  <SelectTrigger id="compare-metric">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {metricItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {mode === "time-shift" && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="compare-agent">Agent</Label>
                  <AgentSelect
                    id="compare-agent"
                    agents={agents}
                    value={agentId}
                    labels={agentLabels}
                    onValueChange={(value) => {
                      setAgentId(value);
                      const nextAgent = agents.find((a) => a.id === value) ?? null;
                      if (isAgentOffline(nextAgent)) {
                        applyTimeShiftRange(
                          presetTimeShift(WINDOW_MS["15m"], timeShiftAnchorNow(nextAgent)),
                        );
                      }
                    }}
                  />
                </div>
              )}

              {showDeviceSelect && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="compare-device">Device</Label>
                  <Select
                    value={activeDeviceId}
                    items={deviceOptions}
                    onValueChange={(value) => {
                      if (value != null) setSelectedDeviceId(value);
                    }}
                  >
                    <SelectTrigger id="compare-device" className="font-mono">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {deviceOptions.map((item) => (
                        <SelectItem key={item.value} value={item.value} className="font-mono">
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="compare-sigma">Sigma (z-score)</Label>
                <Input
                  id="compare-sigma"
                  type="number"
                  step="0.1"
                  min={0.1}
                  value={sigma}
                  aria-invalid={!sigmaValid}
                  onChange={(e) => setSigma(Number(e.target.value))}
                />
              </div>

              {showKInput && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="compare-k">EDS k factor (&gt; 1)</Label>
                  <Input
                    id="compare-k"
                    type="number"
                    step="0.1"
                    min={1.1}
                    value={kText}
                    aria-invalid={!kValid}
                    onChange={(e) => setKText(e.target.value)}
                  />
                </div>
              )}
            </div>

            {!sigmaValid && (
              <p className="text-xs text-destructive">Sigma must be greater than 0.</p>
            )}
            {showKInput && !kValid && (
              <p className="text-xs text-destructive">EDS k factor must be greater than 1.</p>
            )}

            {mode === "time-shift" && (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      applyTimeShiftRange(presetTimeShift(WINDOW_MS["15m"], timeShiftAnchorNow()))
                    }
                  >
                    Last 15m vs Previous 15m
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      applyTimeShiftRange(presetTimeShift(WINDOW_MS["1h"], timeShiftAnchorNow()))
                    }
                  >
                    Last 1h vs Previous 1h
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      applyTimeShiftRange(presetTodayVsYesterday(timeShiftAnchorNow()))
                    }
                  >
                    Today vs Yesterday
                  </Button>
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                  <Card size="sm" className="gap-2 px-(--card-spacing)">
                    <p className="text-[10px] tracking-wide text-muted-foreground uppercase">
                      Window A (Baseline)
                    </p>
                    <DateRangeFields
                      from={winAFrom}
                      to={winATo}
                      onFrom={setWinAFrom}
                      onTo={setWinATo}
                    />
                  </Card>
                  <Card size="sm" className="gap-2 px-(--card-spacing)">
                    <p className="text-[10px] tracking-wide text-muted-foreground uppercase">
                      Window B (Comparison)
                    </p>
                    <DateRangeFields
                      from={winBFrom}
                      to={winBTo}
                      onFrom={setWinBFrom}
                      onTo={setWinBTo}
                    />
                  </Card>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={loading || reportLoading || !optionsValid || offlineSeriesLoading}
                    onClick={runTimeShiftCompareAndAnalyze}
                  >
                    {loading ? "Loading & analyzing…" : "Compare & Analyze"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading || reportLoading || !optionsValid || offlineSeriesLoading}
                    onClick={onReportClick}
                  >
                    {reportLoading ? "Generating…" : "Download PDF"}
                  </Button>
                </div>
              </div>
            )}

            {mode === "multi-agent" && (
              <div className="flex flex-col gap-4">
                <div>
                  <Label className="mb-2 block text-[10px] tracking-wide text-muted-foreground uppercase">
                    Agents (2–4)
                  </Label>
                  <div className="flex flex-wrap gap-2">
                    {agents.map((a) => {
                      const selected = multiAgents.includes(a.id);
                      const label = agentLabels.get(a.id) ?? a.id;
                      return (
                        <Button
                          key={a.id}
                          type="button"
                          size="xs"
                          variant={selected ? "secondary" : "outline"}
                          onClick={() => toggleMultiAgent(a.id)}
                          title={agentTooltip(a)}
                          className={cn(!agentHasFriendlyName(a) && "font-mono")}
                        >
                          <StatusDot tone={isAgentOnline(a) ? "online" : "offline"} />
                          {label}
                        </Button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {(["15m", "1h", "6h", "custom"] as const).map((p) => (
                    <Button
                      key={p}
                      size="xs"
                      variant={multiPreset === p ? "secondary" : "outline"}
                      onClick={() => {
                        setMultiPreset(p);
                        if (p !== "custom") {
                          const range = windowRangeMs(WINDOW_MS[p], multiAgentAnchorNow());
                          setCustomFrom(toDatetimeLocalValue(range.from));
                          setCustomTo(toDatetimeLocalValue(range.to));
                        }
                      }}
                    >
                      {p === "custom" ? "Custom" : p}
                    </Button>
                  ))}
                </div>

                {multiPreset === "custom" && (
                  <div className="sm:max-w-md">
                    <DateRangeFields
                      from={customFrom}
                      to={customTo}
                      onFrom={setCustomFrom}
                      onTo={setCustomTo}
                    />
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={loading || reportLoading || !optionsValid}
                    onClick={runMultiAgentOverlayAndAnalyze}
                  >
                    {loading ? "Loading & analyzing…" : "Overlay & Analyze"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loading || reportLoading || !optionsValid}
                    onClick={onReportClick}
                  >
                    {reportLoading ? "Generating…" : "Download PDF"}
                  </Button>
                </div>
              </div>
            )}
          </Card>

          {dbNotice && (
            <Alert variant="warning">
              <AlertDescription>{dbNotice}</AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <Card className="gap-4 p-4">
            <ComparisonChart
              x={chartX}
              series={chartSeries}
              formatValue={formatValue}
              timeAxis={timeAxis}
              height={300}
            />
            {!loading && chartSeries.length === 0 && (
              <p className="text-center text-xs text-muted-foreground">
                Configure options above and click{" "}
                {mode === "time-shift" ? "Compare & Analyze" : "Overlay & Analyze"}.
              </p>
            )}
            {analysisError && (
              <Alert variant="destructive">
                <AlertDescription>{analysisError}</AlertDescription>
              </Alert>
            )}
            {analysisRuns.length > 0 && (
              <AnalysisResultsPanel
                runs={analysisRuns}
                metricType={loadedMetric ?? metricType}
                sigma={submittedSigma}
                edsK={submittedK}
                showEds={submittedShowEds}
              />
            )}
          </Card>
        </>
      )}
    </div>
  );
}
