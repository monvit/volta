import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowsLeftRightIcon, DatabaseIcon, UsersIcon } from "@phosphor-icons/react";
import {
  fetchAgentMetrics,
  fetchAnalysisReport,
  MetricsUnavailableError,
  runAnalysis,
} from "@/api/client";
import {
  downloadAnalysisReport,
  type AnalysisRequestPayload,
  type AnalysisResult,
} from "@/lib/analysis";
import { AnalysisResultsPanel } from "@/components/charts/analysis-results-panel";
import { ComparisonChart } from "@/components/charts/comparison-chart";
import { ComparisonSummaryTable } from "@/components/charts/comparison-summary-table";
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
import {
  alignOnX,
  buildSeriesSummaries,
  COMMON_COMPARE_METRICS,
  COMPARISON_COLORS,
  fromDatetimeLocalValue,
  parseMetricPoints,
  toDatetimeLocalValue,
  toRelativeElapsed,
  toRFC3339,
  type RawPoint,
} from "@/lib/compare";
import { formatMetricValue, getMetricMeta } from "@/lib/metrics";
import { MetricType } from "@/proto/gen/types/metric_pb";
import { useAgents, useSelectedAgentId } from "@/stores/agent-store";
import { useBaseUrl } from "@/stores/connection-store";
import { useSeries } from "@/stores/metrics-store";

type CompareMode = "time-shift" | "multi-agent";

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

export function ComparePage() {
  const baseUrl = useBaseUrl();
  const agents = useAgents();
  const selectedAgentId = useSelectedAgentId();
  const liveSeries = useSeries();

  const [mode, setMode] = useState<CompareMode>("time-shift");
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
  const [dbNotice, setDbNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [liveNotice, setLiveNotice] = useState<string | null>(null);

  const [analysisRuns, setAnalysisRuns] = useState<
    { label: string; result: AnalysisResult }[]
  >([]);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [sigma, setSigma] = useState(3);
  const [alpha, setAlpha] = useState(1.0);
  const [beta, setBeta] = useState(0.0);
  const [chartX, setChartX] = useState<number[]>([]);
  const [chartSeries, setChartSeries] = useState<
    { label: string; color: string; values: (number | null)[] }[]
  >([]);
  const [summaryInput, setSummaryInput] = useState<
    { label: string; color: string; xs: number[]; ys: number[] }[]
  >([]);
  const [loadedMetric, setLoadedMetric] = useState<MetricType | null>(null);
  const [timeAxis, setTimeAxis] = useState(false);

  useEffect(() => {
    if (selectedAgentId && !agentId) setAgentId(selectedAgentId);
  }, [selectedAgentId, agentId]);

  useEffect(() => {
    setAnalysisRuns([]);
    setAnalysisError(null);
  }, [
    alpha,
    beta,
    sigma,
    metricType,
    agentId,
    mode,
    winAFrom,
    winATo,
    winBFrom,
    winBTo,
    multiAgents,
    multiPreset,
    customFrom,
    customTo,
  ]);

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

  const formatValue = useCallback(
    (v: number) => {
      const { value, unit } = formatMetricValue(metricType, v);
      return unit ? `${value} ${unit}` : value;
    },
    [metricType],
  );

  const applyAligned = useCallback(
    (
      aligned: ReturnType<typeof alignOnX>,
      meta: { label: string; color: string; xs: number[]; ys: number[] }[],
      useTimeAxis: boolean,
      metric: MetricType,
    ) => {
      setChartX(aligned.x);
      setChartSeries(
        aligned.ys.map((values, i) => ({
          label: meta[i]?.label ?? `Series ${i + 1}`,
          color: meta[i]?.color ?? COMPARISON_COLORS[i % COMPARISON_COLORS.length],
          values,
        })),
      );
      setSummaryInput(meta);
      setLoadedMetric(metric);
      setTimeAxis(useTimeAxis);
    },
    [],
  );

  const clearChart = useCallback(() => {
    setChartX([]);
    setChartSeries([]);
    setSummaryInput([]);
    setLoadedMetric(null);
  }, []);

  const loadTimeShiftHistory = useCallback(async () => {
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
    setDbNotice(null);
    setLiveNotice(null);

    try {
      const [ptsA, ptsB] = await Promise.all([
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

      const rawA = parseMetricPoints(ptsA);
      const rawB = parseMetricPoints(ptsB);
      if (rawA.length < 2 || rawB.length < 2) {
        setError("Not enough samples in one or both windows.");
        clearChart();
        return;
      }

      const relA = toRelativeElapsed(rawA, aFrom);
      const relB = toRelativeElapsed(rawB, bFrom);
      const aligned = alignOnX([relA, relB]);
      const meta = [
        {
          label: "Window A (Baseline)",
          color: COMPARISON_COLORS[0],
          xs: relA.xs,
          ys: relA.ys,
        },
        {
          label: "Window B (Comparison)",
          color: COMPARISON_COLORS[1],
          xs: relB.xs,
          ys: relB.ys,
        },
      ];
      applyAligned(aligned, meta, false, metricType);
    } catch (err) {
      if (err instanceof MetricsUnavailableError) {
        setDbNotice(err.message);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      clearChart();
    } finally {
      setLoading(false);
    }
  }, [agentId, baseUrl, metricType, winAFrom, winATo, winBFrom, winBTo, applyAligned, clearChart]);

  const compareLiveHalves = useCallback(() => {
    setError(null);
    setDbNotice(null);
    setLiveNotice(null);

    const series = Object.values(liveSeries).find((s) => s.type === metricType);
    if (!series || series.values.length < 4) {
      setError("No live buffer for this metric — stream data first or pick another type.");
      clearChart();
      return;
    }

    const mid = Math.floor(series.values.length / 2);
    const slice = (from: number, to: number) => ({
      times: series.times.slice(from, to),
      values: series.values.slice(from, to),
    });
    const first = slice(0, mid);
    const second = slice(mid, series.values.length);

    const toRaw = (seg: { times: number[]; values: number[] }): RawPoint[] =>
      seg.times.map((tMs, i) => ({ tMs, value: seg.values[i] }));

    const rawA = toRaw(first);
    const rawB = toRaw(second);
    const relA = toRelativeElapsed(rawA, rawA[0]?.tMs ?? 0);
    const relB = toRelativeElapsed(rawB, rawB[0]?.tMs ?? 0);
    const aligned = alignOnX([relA, relB]);
    const meta = [
      {
        label: "Live 1st half (Baseline)",
        color: COMPARISON_COLORS[0],
        xs: relA.xs,
        ys: relA.ys,
      },
      {
        label: "Live 2nd half (Comparison)",
        color: COMPARISON_COLORS[1],
        xs: relB.xs,
        ys: relB.ys,
      },
    ];
    applyAligned(aligned, meta, false, metricType);
    setLiveNotice("Using the rolling live buffer — no database required.");
  }, [liveSeries, metricType, applyAligned, clearChart]);

  const loadMultiAgent = useCallback(async () => {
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
    setDbNotice(null);
    setLiveNotice(null);

    try {
      const results = await Promise.all(
        multiAgents.map((id) =>
          fetchAgentMetrics(baseUrl, id, {
            from: toRFC3339(range.from),
            to: toRFC3339(range.to),
            metricType,
            limit: METRICS_LIMIT,
          }),
        ),
      );

      const parsed = results.map((pts, i) => ({
        id: multiAgents[i],
        raw: parseMetricPoints(pts),
      }));

      if (parsed.some((p) => p.raw.length < 2)) {
        setError("Not enough samples for one or more agents.");
        clearChart();
        return;
      }

      const slices = parsed.map((p) => ({
        xs: p.raw.map((r) => r.tMs / 1000),
        ys: p.raw.map((r) => r.value),
      }));
      const aligned = alignOnX(slices);
      const meta = parsed.map((p, i) => ({
        label: p.id,
        color: COMPARISON_COLORS[i % COMPARISON_COLORS.length],
        xs: slices[i].xs,
        ys: slices[i].ys,
      }));
      applyAligned(aligned, meta, true, metricType);
    } catch (err) {
      if (err instanceof MetricsUnavailableError) {
        setDbNotice(err.message);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
      clearChart();
    } finally {
      setLoading(false);
    }
  }, [
    multiAgents,
    baseUrl,
    metricType,
    multiPreset,
    customFrom,
    customTo,
    applyAligned,
    clearChart,
  ]);

  const applyPreset = (durationMs: number) => {
    const { a, b } = presetTimeShift(durationMs);
    setWinAFrom(toDatetimeLocalValue(a.from));
    setWinATo(toDatetimeLocalValue(a.to));
    setWinBFrom(toDatetimeLocalValue(b.from));
    setWinBTo(toDatetimeLocalValue(b.to));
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

  const summaryRows = useMemo(() => buildSeriesSummaries(summaryInput), [summaryInput]);

  const metricLabel = getMetricMeta(metricType).label;
  const analysisOptionsValid =
    Number.isFinite(sigma) &&
    sigma > 0 &&
    Number.isFinite(alpha) &&
    alpha >= 0 &&
    Number.isFinite(beta) &&
    beta >= 0;
  const buildAnalysisRequests = useCallback(() => {
    if (!analysisOptionsValid) {
      setAnalysisError("Sigma must be greater than 0 and EDS parameters must be non-negative.");
      return null;
    }

    let requests: { label: string; agentId: string; from: number; to: number }[];
    if (mode === "time-shift") {
      if (!agentId) {
        setAnalysisError("Select an agent.");
        return null;
      }
      const aFrom = fromDatetimeLocalValue(winAFrom);
      const aTo = fromDatetimeLocalValue(winATo);
      const bFrom = fromDatetimeLocalValue(winBFrom);
      const bTo = fromDatetimeLocalValue(winBTo);
      if (![aFrom, aTo, bFrom, bTo].every(Number.isFinite) || aTo <= aFrom || bTo <= bFrom) {
        setAnalysisError("Check window A/B date ranges.");
        return null;
      }
      requests = [
        { label: "Window A (Baseline)", agentId, from: aFrom, to: aTo },
        { label: "Window B (Comparison)", agentId, from: bFrom, to: bTo },
      ];
    } else {
      if (multiAgents.length < 2 || multiAgents.length > 4) {
        setAnalysisError("Select 2–4 agents.");
        return null;
      }
      const range = multiWindowFromPreset(multiPreset, customFrom, customTo);
      if (!range) {
        setAnalysisError("Invalid custom time window.");
        return null;
      }
      requests = multiAgents.map((id) => ({
        label: id,
        agentId: id,
        from: range.from,
        to: range.to,
      }));
    }

    return requests.map((request) => ({
      label: request.label,
      agentId: request.agentId,
      payload: {
        from: toRFC3339(request.from),
        to: toRFC3339(request.to),
        metric_types: [metricType],
        bucket_seconds: 60,
        sigma,
        min_points: 8,
        sma_period: 10,
        ema_period: 10,
        alpha,
        beta,
        pairs: [],
      } satisfies AnalysisRequestPayload,
    }));
  }, [
    analysisOptionsValid,
    mode,
    agentId,
    winAFrom,
    winATo,
    winBFrom,
    winBTo,
    multiAgents,
    multiPreset,
    customFrom,
    customTo,
    metricType,
    sigma,
    alpha,
    beta,
  ]);

  const onAnalyzeClick = useCallback(async () => {
    if (analysisLoading || reportLoading) return;
    const requests = buildAnalysisRequests();
    if (!requests) return;

    setAnalysisLoading(true);
    setAnalysisRuns([]);
    setAnalysisError(null);
    setError(null);

    try {
      const runs = await Promise.all(
        requests.map(async (request) => ({
          label: request.label,
          result: await runAnalysis(baseUrl, request.agentId, request.payload),
        })),
      );
      const baselineMean = runs[0]?.result.series[0]?.mean;
      setAnalysisRuns(
        runs.map((run) => ({
          ...run,
          result: {
            ...run.result,
            series: run.result.series.map((stats) => ({
              ...stats,
              delta_mean_pct:
                baselineMean == null || baselineMean === 0
                  ? null
                  : ((stats.mean - baselineMean) / Math.abs(baselineMean)) * 100,
            })),
          },
        })),
      );
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : String(err));
    } finally {
      setAnalysisLoading(false);
    }
  }, [analysisLoading, reportLoading, buildAnalysisRequests, baseUrl]);

  const onReportClick = useCallback(async () => {
    if (analysisLoading || reportLoading) return;
    const requests = buildAnalysisRequests();
    if (!requests) return;

    setReportLoading(true);
    setAnalysisError(null);
    setError(null);

    try {
      const reports = await Promise.all(
        requests.map(async (request) => ({
          label: request.label,
          blob: await fetchAnalysisReport(baseUrl, request.agentId, request.payload),
        })),
      );
      for (const report of reports) {
        downloadAnalysisReport(report.blob, analysisReportFilename(report.label));
      }
    } catch (err) {
      setAnalysisError(err instanceof Error ? err.message : String(err));
    } finally {
      setReportLoading(false);
    }
  }, [analysisLoading, reportLoading, buildAnalysisRequests, baseUrl]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <ArrowsLeftRightIcon className="size-5 text-muted-foreground" />
        <h1 className="font-heading text-lg font-medium">Analyze</h1>
        <Badge variant="outline" className="font-mono text-[10px]">
          {metricLabel}
        </Badge>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={mode === "time-shift" ? "secondary" : "outline"}
          onClick={() => setMode("time-shift")}
        >
          <DatabaseIcon className="size-4" />
          Time-Shift Overlay
        </Button>
        <Button
          size="sm"
          variant={mode === "multi-agent" ? "secondary" : "outline"}
          onClick={() => setMode("multi-agent")}
        >
          <UsersIcon className="size-4" />
          Multi-Agent Overlay
        </Button>
      </div>

      <Card className="gap-4 p-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
            <div className="flex flex-col gap-1.5 sm:col-span-2">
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
              aria-invalid={!Number.isFinite(sigma) || sigma <= 0}
              onChange={(e) => setSigma(Number(e.target.value))}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="compare-alpha">EDS alpha</Label>
            <Input
              id="compare-alpha"
              type="number"
              step="0.1"
              min={0}
              value={alpha}
              aria-invalid={!Number.isFinite(alpha) || alpha < 0}
              onChange={(e) => setAlpha(Number(e.target.value))}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="compare-beta">EDS beta</Label>
            <Input
              id="compare-beta"
              type="number"
              step="0.1"
              min={0}
              value={beta}
              aria-invalid={!Number.isFinite(beta) || beta < 0}
              onChange={(e) => setBeta(Number(e.target.value))}
            />
          </div>
        </div>

        {mode === "time-shift" && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <Button size="xs" variant="outline" onClick={() => applyPreset(15 * 60_000)}>
                Last 15m vs Previous 15m
              </Button>
              <Button size="xs" variant="outline" onClick={() => applyPreset(60 * 60_000)}>
                Last 1h vs Previous 1h
              </Button>
              <Button size="xs" variant="secondary" onClick={compareLiveHalves}>
                Compare live buffer halves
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

            <Button size="sm" disabled={loading} onClick={loadTimeShiftHistory}>
              {loading ? "Loading…" : "Load & compare windows"}
            </Button>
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
                        p === "15m" ? 15 * 60_000 : p === "1h" ? 60 * 60_000 : 6 * 60 * 60_000,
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

            <Button size="sm" disabled={loading} onClick={loadMultiAgent}>
              {loading ? "Loading…" : "Load & overlay agents"}
            </Button>
          </div>
        )}
      </Card>

      {dbNotice && (
        <Alert variant="warning">
          <AlertDescription>
            {dbNotice} Use “Compare live buffer halves” for a live-only demo.
          </AlertDescription>
        </Alert>
      )}
      {liveNotice && <p className="text-xs text-muted-foreground">{liveNotice}</p>}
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
            Configure options above and load a comparison.
          </p>
        )}
        {summaryRows.length > 0 && (
          <ComparisonSummaryTable rows={summaryRows} metricType={loadedMetric ?? metricType} />
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={analysisLoading || reportLoading || !analysisOptionsValid}
            onClick={onAnalyzeClick}
          >
            {analysisLoading ? "Analyzing…" : "Run analysis"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={analysisLoading || reportLoading || !analysisOptionsValid}
            onClick={onReportClick}
          >
            {reportLoading ? "Generating…" : "Download PDF"}
          </Button>
        </div>
        {!analysisOptionsValid && (
          <p className="text-xs text-destructive">
            Sigma must be greater than 0 and EDS parameters must be non-negative.
          </p>
        )}
        {analysisError && (
          <Alert variant="destructive">
            <AlertDescription>{analysisError}</AlertDescription>
          </Alert>
        )}
        {analysisRuns.map((run) => (
          <section key={run.label} className="flex flex-col gap-3">
            <h3 className="font-heading text-sm font-medium">{run.label}</h3>
            <AnalysisResultsPanel
              result={run.result}
              metricType={loadedMetric ?? metricType}
              sigma={sigma}
              alpha={alpha}
              beta={beta}
            />
          </section>
        ))}
      </Card>
    </div>
  );
}
