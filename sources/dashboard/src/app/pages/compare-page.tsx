import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowsLeftRightIcon,
  ChartLineIcon,
  DatabaseIcon,
  UsersIcon,
} from "@phosphor-icons/react";
import {
  fetchAgentMetrics,
  fetchAnalysisReport,
  MetricsUnavailableError,
  runAnalysis,
} from "@/api/client";
import {
  AnalysisResultsPanel,
  type AnalysisRun,
} from "@/components/charts/analysis-results-panel";
import { ComparisonChart } from "@/components/charts/comparison-chart";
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
import { MultiMetricAnalysis } from "@/features/analysis/multi-metric-analysis";
import {
  buildEnergyBaselines,
  downloadAnalysisReport,
  type AnalysisRequestPayload,
  type AnalysisResult,
  type EnergyBaseline,
} from "@/lib/analysis";
import {
  alignOnX,
  COMMON_COMPARE_METRICS,
  COMPARISON_COLORS,
  fromDatetimeLocalValue,
  parseMetricPoints,
  toDatetimeLocalValue,
  toRelativeElapsed,
  toRFC3339,
} from "@/lib/compare";
import { formatMetricValue, getMetricMeta, isPowerMetric } from "@/lib/metrics";
import { MetricType } from "@/proto/gen/types/metric_pb";
import { useAgents, useSelectedAgentId } from "@/stores/agent-store";
import { useBaseUrl } from "@/stores/connection-store";
import { useSeries } from "@/stores/metrics-store";
import {
  useCompareInitialSeriesKey,
  useCompareMode,
  useUiActions,
} from "@/stores/ui-store";

type MultiWindowPreset = "15m" | "1h" | "6h" | "custom";

const METRICS_LIMIT = 50_000;

function windowRangeMs(durationMs: number, endMs = Date.now()) {
  return { from: endMs - durationMs, to: endMs };
}

function presetTimeShift(durationMs: number) {
  const toB = Date.now();
  const fromB = toB - durationMs;
  const toA = fromB;
  const fromA = toA - durationMs;
  return { a: { from: fromA, to: toA }, b: { from: fromB, to: toB } };
}

function presetTodayVsYesterday() {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const elapsedMs = now.getTime() - todayStart;
  if (elapsedMs < 60_000) {
    return presetTimeShift(24 * 60 * 60_000);
  }
  const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  return {
    a: { from: yesterdayStart, to: yesterdayStart + elapsedMs },
    b: { from: todayStart, to: now.getTime() },
  };
}

function analysisReportFilename(label: string) {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "analysis";
  return `volta-${slug}-report.pdf`;
}

function multiWindowFromPreset(preset: MultiWindowPreset, customFrom: string, customTo: string) {
  const now = Date.now();
  switch (preset) {
    case "15m":
      return windowRangeMs(15 * 60_000, now);
    case "1h":
      return windowRangeMs(60 * 60_000, now);
    case "6h":
      return windowRangeMs(6 * 60 * 60_000, now);
    case "custom": {
      const from = fromDatetimeLocalValue(customFrom);
      const to = fromDatetimeLocalValue(customTo);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
        return null;
      }
      return { from, to };
    }
  }
}

function attachDeltaAgainstBaseline(runs: AnalysisRun[]): AnalysisRun[] {
  const baselineSeries = runs[0]?.result.series ?? [];
  const baselineByKey = new Map(
    baselineSeries.map((s) => [`${s.metric_type}@${s.device_id}`, s.mean]),
  );
  const fallbackBaselineMean = baselineSeries[0]?.mean;

  return runs.map((run, index) => ({
    ...run,
    result: {
      ...run.result,
      series: run.result.series.map((stats) => {
        if (index === 0) {
          return { ...stats, delta_mean_pct: 0 };
        }
        const key = `${stats.metric_type}@${stats.device_id}`;
        const refMean = baselineByKey.get(key) ?? fallbackBaselineMean;
        return {
          ...stats,
          delta_mean_pct:
            refMean == null || refMean === 0
              ? null
              : ((stats.mean - refMean) / Math.abs(refMean)) * 100,
        };
      }),
    },
  }));
}

function buildPayload(
  fromMs: number,
  toMs: number,
  metricType: MetricType,
  sigma: number,
  edsK?: number,
  energyBaselines?: Record<string, EnergyBaseline>,
): AnalysisRequestPayload {
  return {
    from: toRFC3339(fromMs),
    to: toRFC3339(toMs),
    metric_types: [metricType],
    bucket_seconds: 60,
    sigma,
    min_points: 8,
    sma_period: 10,
    ema_period: 10,
    eds_k: edsK,
    energy_baselines:
      energyBaselines && Object.keys(energyBaselines).length > 0 ? energyBaselines : undefined,
    pairs: [],
  };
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
  const [multiAgents, setMultiAgents] = useState<string[]>(() =>
    agents.slice(0, 2).map((a) => a.id),
  );
  const [multiPreset, setMultiPreset] = useState<MultiWindowPreset>("1h");
  const [customFrom, setCustomFrom] = useState(() =>
    toDatetimeLocalValue(Date.now() - 60 * 60_000),
  );
  const [customTo, setCustomTo] = useState(() => toDatetimeLocalValue(Date.now()));

  const preset15 = useMemo(() => presetTimeShift(15 * 60_000), []);
  const [winAFrom, setWinAFrom] = useState(() => toDatetimeLocalValue(preset15.a.from));
  const [winATo, setWinATo] = useState(() => toDatetimeLocalValue(preset15.a.to));
  const [winBFrom, setWinBFrom] = useState(() => toDatetimeLocalValue(preset15.b.from));
  const [winBTo, setWinBTo] = useState(() => toDatetimeLocalValue(preset15.b.to));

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

  const isPower = isPowerMetric(metricType);
  const showKInput = mode === "time-shift" && isPower;
  const kValue = Number(kText);
  const kValid = !showKInput || (Number.isFinite(kValue) && kValue > 1);
  const sigmaValid = Number.isFinite(sigma) && sigma > 0;
  const optionsValid = sigmaValid && kValid;

  useEffect(() => {
    if (selectedAgentId && !agentId) setAgentId(selectedAgentId);
  }, [selectedAgentId, agentId]);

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
    return [...types].sort((a, b) => a - b);
  }, [liveSeries]);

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

  const applyTimeShiftRange = (range: {
    a: { from: number; to: number };
    b: { from: number; to: number };
  }) => {
    setWinAFrom(toDatetimeLocalValue(range.a.from));
    setWinATo(toDatetimeLocalValue(range.a.to));
    setWinBFrom(toDatetimeLocalValue(range.b.from));
    setWinBTo(toDatetimeLocalValue(range.b.to));
  };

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
    const aFrom = fromDatetimeLocalValue(winAFrom);
    const aTo = fromDatetimeLocalValue(winATo);
    const bFrom = fromDatetimeLocalValue(winBFrom);
    const bTo = fromDatetimeLocalValue(winBTo);
    if (![aFrom, aTo, bFrom, bTo].every(Number.isFinite) || aTo <= aFrom || bTo <= bFrom) {
      setError("Check window A/B date ranges.");
      return;
    }

    setLoading(true);
    setError(null);
    setAnalysisError(null);
    setDbNotice(null);
    setAnalysisRuns([]);

    const edsK = isPower ? kValue : undefined;

    try {
      // Load chart points for both windows in parallel with Window A analysis.
      const metricsPromise = Promise.all([
        fetchAgentMetrics(baseUrl, agentId, {
          from: toRFC3339(aFrom),
          to: toRFC3339(aTo),
          metricType,
          limit: METRICS_LIMIT,
        }),
        fetchAgentMetrics(baseUrl, agentId, {
          from: toRFC3339(bFrom),
          to: toRFC3339(bTo),
          metricType,
          limit: METRICS_LIMIT,
        }),
      ]);

      const analysisPromise: Promise<
        { ok: true; runs: AnalysisRun[] } | { ok: false; message: string }
      > = (async () => {
        try {
          const resultA: AnalysisResult = await runAnalysis(
            baseUrl,
            agentId,
            buildPayload(aFrom, aTo, metricType, sigma, edsK),
          );
          const baselines = isPower ? buildEnergyBaselines(resultA.energy_delays) : {};
          const hasBaselines = Object.keys(baselines).length > 0;
          const resultB: AnalysisResult = await runAnalysis(
            baseUrl,
            agentId,
            buildPayload(
              bFrom,
              bTo,
              metricType,
              sigma,
              hasBaselines ? edsK : undefined,
              hasBaselines ? baselines : undefined,
            ),
          );
          const runs: AnalysisRun[] = [
            { label: "Window A (Baseline)", color: COMPARISON_COLORS[0], result: resultA },
            { label: "Window B (Comparison)", color: COMPARISON_COLORS[1], result: resultB },
          ];
          return { ok: true, runs: attachDeltaAgainstBaseline(runs) };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) };
        }
      })();

      const [ptsA, ptsB] = await metricsPromise;
      const rawA = parseMetricPoints(ptsA);
      const rawB = parseMetricPoints(ptsB);
      if (rawA.length < 2 || rawB.length < 2) {
        setError("Not enough samples in one or both windows.");
        clearResults();
        await analysisPromise;
        return;
      }

      const relA = toRelativeElapsed(rawA, aFrom);
      const relB = toRelativeElapsed(rawB, bFrom);
      const aligned = alignOnX([relA, relB]);
      setChartX(aligned.x);
      setChartSeries([
        { label: "Window A (Baseline)", color: COMPARISON_COLORS[0], values: aligned.ys[0] },
        { label: "Window B (Comparison)", color: COMPARISON_COLORS[1], values: aligned.ys[1] },
      ]);
      setLoadedMetric(metricType);
      setTimeAxis(false);

      const analysisOutcome = await analysisPromise;
      if (analysisOutcome.ok) {
        setAnalysisRuns(analysisOutcome.runs);
        setSubmittedSigma(sigma);
        setSubmittedK(edsK);
        setSubmittedShowEds(isPower);
      } else {
        setAnalysisError(analysisOutcome.message);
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
    isPower,
    kValue,
    baseUrl,
    metricType,
    sigma,
    clearResults,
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
    const range = multiWindowFromPreset(multiPreset, customFrom, customTo);
    if (!range) {
      setError("Invalid custom time window.");
      return;
    }

    setLoading(true);
    setError(null);
    setAnalysisError(null);
    setDbNotice(null);
    setAnalysisRuns([]);

    try {
      const metricsPromise = Promise.all(
        multiAgents.map((id) =>
          fetchAgentMetrics(baseUrl, id, {
            from: toRFC3339(range.from),
            to: toRFC3339(range.to),
            metricType,
            limit: METRICS_LIMIT,
          }),
        ),
      );

      // Multi-agent never calculates EDS (eds_k omitted).
      const analysisPromise: Promise<
        { ok: true; runs: AnalysisRun[] } | { ok: false; message: string }
      > = (async () => {
        try {
          const results = await Promise.all(
            multiAgents.map((id) =>
              runAnalysis(baseUrl, id, buildPayload(range.from, range.to, metricType, sigma)),
            ),
          );
          const runs: AnalysisRun[] = results.map((result, i) => ({
            label: multiAgents[i],
            color: COMPARISON_COLORS[i % COMPARISON_COLORS.length],
            result,
          }));
          return { ok: true, runs: attachDeltaAgainstBaseline(runs) };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) };
        }
      })();

      const results = await metricsPromise;
      const parsed = results.map((pts, i) => ({
        id: multiAgents[i],
        raw: parseMetricPoints(pts),
      }));

      if (parsed.some((p) => p.raw.length < 2)) {
        setError("Not enough samples for one or more agents.");
        clearResults();
        await analysisPromise;
        return;
      }

      const slices = parsed.map((p) => ({
        xs: p.raw.map((r) => r.tMs / 1000),
        ys: p.raw.map((r) => r.value),
      }));
      const aligned = alignOnX(slices);
      setChartX(aligned.x);
      setChartSeries(
        aligned.ys.map((values, i) => ({
          label: parsed[i].id,
          color: COMPARISON_COLORS[i % COMPARISON_COLORS.length],
          values,
        })),
      );
      setLoadedMetric(metricType);
      setTimeAxis(true);

      const analysisOutcome = await analysisPromise;
      if (analysisOutcome.ok) {
        setAnalysisRuns(analysisOutcome.runs);
        setSubmittedSigma(sigma);
        setSubmittedK(undefined);
        setSubmittedShowEds(false);
      } else {
        setAnalysisError(analysisOutcome.message);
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
  }, [
    loading,
    reportLoading,
    sigmaValid,
    multiAgents,
    multiPreset,
    customFrom,
    customTo,
    baseUrl,
    metricType,
    sigma,
    clearResults,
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
        const aFrom = fromDatetimeLocalValue(winAFrom);
        const aTo = fromDatetimeLocalValue(winATo);
        const bFrom = fromDatetimeLocalValue(winBFrom);
        const bTo = fromDatetimeLocalValue(winBTo);
        if (![aFrom, aTo, bFrom, bTo].every(Number.isFinite) || aTo <= aFrom || bTo <= bFrom) {
          setAnalysisError("Check window A/B date ranges.");
          return;
        }

        const edsK = isPower ? kValue : undefined;
        let baselines: Record<string, EnergyBaseline> = {};
        if (isPower) {
          const baselineRun = await runAnalysis(
            baseUrl,
            agentId,
            buildPayload(aFrom, aTo, metricType, sigma, edsK),
          );
          baselines = buildEnergyBaselines(baselineRun.energy_delays);
        }
        const hasBaselines = Object.keys(baselines).length > 0;

        const [blobA, blobB] = await Promise.all([
          fetchAnalysisReport(baseUrl, agentId, buildPayload(aFrom, aTo, metricType, sigma, edsK)),
          fetchAnalysisReport(
            baseUrl,
            agentId,
            buildPayload(
              bFrom,
              bTo,
              metricType,
              sigma,
              hasBaselines ? edsK : undefined,
              hasBaselines ? baselines : undefined,
            ),
          ),
        ]);
        downloadAnalysisReport(blobA, analysisReportFilename("Window A (Baseline)"));
        downloadAnalysisReport(blobB, analysisReportFilename("Window B (Comparison)"));
      } else if (mode === "multi-agent") {
        if (multiAgents.length < 2 || multiAgents.length > 4) {
          setAnalysisError("Select 2–4 agents.");
          return;
        }
        const range = multiWindowFromPreset(multiPreset, customFrom, customTo);
        if (!range) {
          setAnalysisError("Invalid custom time window.");
          return;
        }
        const reports = await Promise.all(
          multiAgents.map(async (id) => ({
            label: id,
            blob: await fetchAnalysisReport(
              baseUrl,
              id,
              buildPayload(range.from, range.to, metricType, sigma),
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
    isPower,
    kValue,
    baseUrl,
    metricType,
    sigma,
    multiAgents,
    multiPreset,
    customFrom,
    customTo,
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
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
                  <Select
                    value={agentId}
                    items={
                      agents.length === 0
                        ? [{ value: "", label: "No agents" }]
                        : agents.map((agent) => ({ value: agent.id, label: agent.id }))
                    }
                    onValueChange={(value) => {
                      if (value != null) setAgentId(value);
                    }}
                  >
                    <SelectTrigger id="compare-agent" className="font-mono">
                      <SelectValue placeholder="No agents" />
                    </SelectTrigger>
                    <SelectContent>
                      {agents.length === 0 && <SelectItem value="">No agents</SelectItem>}
                      {agents.map((agent) => (
                        <SelectItem key={agent.id} value={agent.id} className="font-mono">
                          {agent.id}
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
                    onClick={() => applyTimeShiftRange(presetTimeShift(15 * 60_000))}
                  >
                    Last 15m vs Previous 15m
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => applyTimeShiftRange(presetTimeShift(60 * 60_000))}
                  >
                    Last 1h vs Previous 1h
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => applyTimeShiftRange(presetTodayVsYesterday())}
                  >
                    Today vs Yesterday
                  </Button>
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                  <Card size="sm" className="gap-2 px-(--card-spacing)">
                    <p className="text-[10px] tracking-wide text-muted-foreground uppercase">
                      Window A (Baseline)
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex flex-col gap-1">
                        <Label className="text-[10px]">From</Label>
                        <Input
                          type="datetime-local"
                          className="text-xs"
                          value={winAFrom}
                          onChange={(e) => setWinAFrom(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label className="text-[10px]">To</Label>
                        <Input
                          type="datetime-local"
                          className="text-xs"
                          value={winATo}
                          onChange={(e) => setWinATo(e.target.value)}
                        />
                      </div>
                    </div>
                  </Card>
                  <Card size="sm" className="gap-2 px-(--card-spacing)">
                    <p className="text-[10px] tracking-wide text-muted-foreground uppercase">
                      Window B (Comparison)
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex flex-col gap-1">
                        <Label className="text-[10px]">From</Label>
                        <Input
                          type="datetime-local"
                          className="text-xs"
                          value={winBFrom}
                          onChange={(e) => setWinBFrom(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label className="text-[10px]">To</Label>
                        <Input
                          type="datetime-local"
                          className="text-xs"
                          value={winBTo}
                          onChange={(e) => setWinBTo(e.target.value)}
                        />
                      </div>
                    </div>
                  </Card>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={loading || reportLoading || !optionsValid}
                    onClick={runTimeShiftCompareAndAnalyze}
                  >
                    {loading ? "Loading & analyzing…" : "Compare & Analyze"}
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

            {mode === "multi-agent" && (
              <div className="flex flex-col gap-4">
                <div>
                  <Label className="mb-2 block text-[10px] tracking-wide text-muted-foreground uppercase">
                    Agents (2–4)
                  </Label>
                  <div className="flex flex-wrap gap-2">
                    {agents.map((a) => {
                      const selected = multiAgents.includes(a.id);
                      return (
                        <Button
                          key={a.id}
                          type="button"
                          size="xs"
                          variant={selected ? "secondary" : "outline"}
                          onClick={() => toggleMultiAgent(a.id)}
                          className="font-mono"
                        >
                          {a.id}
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
                          const range = windowRangeMs(
                            p === "15m"
                              ? 15 * 60_000
                              : p === "1h"
                                ? 60 * 60_000
                                : 6 * 60 * 60_000,
                          );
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
                  <div className="grid grid-cols-2 gap-2 sm:max-w-md">
                    <div className="flex flex-col gap-1">
                      <Label className="text-[10px]">From</Label>
                      <Input
                        type="datetime-local"
                        className="text-xs"
                        value={customFrom}
                        onChange={(e) => setCustomFrom(e.target.value)}
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label className="text-[10px]">To</Label>
                      <Input
                        type="datetime-local"
                        className="text-xs"
                        value={customTo}
                        onChange={(e) => setCustomTo(e.target.value)}
                      />
                    </div>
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
