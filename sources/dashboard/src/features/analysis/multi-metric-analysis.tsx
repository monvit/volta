import { CheckIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchAgentMetrics, MetricsUnavailableError } from "@/api/client";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AgentSelect } from "@/features/agents/agent-select";
import { AnalysisResults } from "@/features/analysis/analysis-results";
import {
  agentLastSeenMs,
  defaultHistoryRangeForAgent,
  historyAnchorMs,
  isAgentOffline,
} from "@/lib/agents";
import { formatAnalysisKeyLabel } from "@/lib/analysis";
import { fromDatetimeLocalValue, toDatetimeLocalValue, toRFC3339 } from "@/lib/compare";
import { WINDOW_MS } from "@/lib/compare-runs";
import { formatGpuTitle, indexGpuGroups } from "@/lib/gpu-groups";
import {
  getMetricMeta,
  historicalAnalysisSeriesKey,
  historicalSeriesKey,
} from "@/lib/metrics";
import { cn } from "@/lib/utils";
import type { MetricType } from "@/proto/gen/types/metric_pb";
import {
  useAgentActions,
  useAgents,
  useSelectedAgent,
  useSelectedAgentId,
} from "@/stores/agent-store";
import {
  useAnalysisActions,
  useAnalysisError,
  useAnalysisLoading,
  useAnalysisResult,
} from "@/stores/analysis-store";
import { useBaseUrl } from "@/stores/connection-store";
import { useSeries } from "@/stores/metrics-store";

type WindowPreset = "15m" | "1h" | "6h" | "24h" | "custom";

const MAX_SELECTED_SERIES = 8; // 8 * 7 / 2 = 28 pairs (server max is 32)

const PRESET_MS = WINDOW_MS;

interface SeriesOption {
  key: string;
  analysisKey: string;
  type: MetricType;
  category: string;
  deviceId: string;
  label: string;
}

interface SubmittedOptions {
  smaPeriod: number;
  emaPeriod: number;
  sigma: number;
  bucketSeconds: number;
}

interface MultiMetricAnalysisProps {
  initialSeriesKey?: string | null;
}

function buildPairs(keys: string[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      pairs.push([keys[i], keys[j]]);
    }
  }
  return pairs;
}

export function MultiMetricAnalysis({ initialSeriesKey }: MultiMetricAnalysisProps) {
  const baseUrl = useBaseUrl();
  const agents = useAgents();
  const agentId = useSelectedAgentId();
  const selectedAgent = useSelectedAgent();
  const { selectAgent } = useAgentActions();
  const seriesMap = useSeries();
  const offline = isAgentOffline(selectedAgent);
  const selectedLastSeenMs = agentLastSeenMs(selectedAgent);

  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [preset, setPreset] = useState<WindowPreset>("1h");
  const [customFrom, setCustomFrom] = useState(() => {
    const range = defaultHistoryRangeForAgent(selectedAgent, PRESET_MS["1h"]);
    return toDatetimeLocalValue(range.from);
  });
  const [customTo, setCustomTo] = useState(() => {
    const range = defaultHistoryRangeForAgent(selectedAgent, PRESET_MS["1h"]);
    return toDatetimeLocalValue(range.to);
  });
  const [bucketSeconds, setBucketSeconds] = useState(60);
  const [sigma, setSigma] = useState(3);
  const [smaPeriod, setSmaPeriod] = useState("10");
  const [emaPeriod, setEmaPeriod] = useState("10");
  const [submittedOptions, setSubmittedOptions] = useState<SubmittedOptions | null>(null);
  const [offlineSeries, setOfflineSeries] = useState<SeriesOption[]>([]);
  const [offlineLoading, setOfflineLoading] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);

  const result = useAnalysisResult();
  const loading = useAnalysisLoading();
  const error = useAnalysisError();
  const { run, reset } = useAnalysisActions();

  useEffect(() => {
    setSubmittedOptions(null);
    return reset;
  }, [agentId, baseUrl, reset]);

  useEffect(() => {
    if (preset === "custom") return;
    const to = historyAnchorMs(offline, selectedLastSeenMs);
    setCustomFrom(toDatetimeLocalValue(to - PRESET_MS[preset]));
    setCustomTo(toDatetimeLocalValue(to));
  }, [agentId, offline, selectedLastSeenMs, preset]);

  // Only react to customFrom/customTo edits while the custom preset is active
  // so updating them alongside a preset switch does not trigger a duplicate fetch.
  const discoveryCustomFrom = preset === "custom" ? customFrom : null;
  const discoveryCustomTo = preset === "custom" ? customTo : null;

  // Discover available historical series from the database when viewing an offline agent.
  useEffect(() => {
    if (!offline || !agentId) {
      setOfflineSeries([]);
      setOfflineLoading(false);
      setOfflineNotice(null);
      return;
    }

    const range =
      preset === "custom"
        ? {
            from: fromDatetimeLocalValue(discoveryCustomFrom ?? ""),
            to: fromDatetimeLocalValue(discoveryCustomTo ?? ""),
          }
        : (() => {
            const to = historyAnchorMs(true, selectedLastSeenMs);
            return { from: to - PRESET_MS[preset], to };
          })();
    if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) {
      setOfflineSeries([]);
      return;
    }

    const controller = new AbortController();
    setOfflineLoading(true);
    setOfflineNotice(null);

    void fetchAgentMetrics(baseUrl, agentId, {
      from: toRFC3339(range.from),
      to: toRFC3339(range.to),
      perSeriesLimit: 1,
      signal: controller.signal,
    })
      .then((points) => {
        const seen = new Map<string, SeriesOption>();
        for (const p of points) {
          const type = p.metric_type as MetricType;
          const analysisKey = historicalAnalysisSeriesKey(type, p.device_id);
          if (!seen.has(analysisKey)) {
            const meta = getMetricMeta(type);
            seen.set(analysisKey, {
              key: historicalSeriesKey(type, p.device_id),
              analysisKey,
              type,
              category: meta.category,
              deviceId: p.device_id && p.device_id !== "" ? p.device_id : "system",
              label: meta.label,
            });
          }
        }
        setOfflineSeries(
          [...seen.values()].sort((a, b) => a.analysisKey.localeCompare(b.analysisKey)),
        );
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setOfflineSeries([]);
        if (err instanceof MetricsUnavailableError) {
          setOfflineNotice("Historical database is disabled on this server.");
        } else {
          setOfflineNotice(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setOfflineLoading(false);
      });

    return () => controller.abort();
  }, [
    offline,
    agentId,
    selectedLastSeenMs,
    baseUrl,
    preset,
    discoveryCustomFrom,
    discoveryCustomTo,
  ]);

  const seriesOptions: SeriesOption[] = useMemo(
    () => (offline ? offlineSeries : Object.values(seriesMap)),
    [offline, offlineSeries, seriesMap],
  );
  const gpuGroupByDeviceId = useMemo(() => indexGpuGroups(seriesOptions), [seriesOptions]);
  const hasMultipleGpus = gpuGroupByDeviceId.size > 1;

  useEffect(() => {
    const available = new Set(seriesOptions.map((item) => item.analysisKey));
    setSelectedKeys((prev) => {
      const valid = prev.filter((key) => available.has(key));
      if (valid.length >= 2) return valid;

      const seed: string[] = [...valid];
      if (initialSeriesKey && available.has(initialSeriesKey) && !seed.includes(initialSeriesKey)) {
        seed.unshift(initialSeriesKey);
      }
      for (const item of seriesOptions) {
        if (seed.length >= 2) break;
        if (!seed.includes(item.analysisKey)) {
          seed.push(item.analysisKey);
        }
      }
      return seed.slice(0, MAX_SELECTED_SERIES);
    });
  }, [seriesOptions, initialSeriesKey]);

  const toggleSeries = (analysisKey: string) => {
    setSelectedKeys((prev) => {
      if (prev.includes(analysisKey)) {
        return prev.filter((k) => k !== analysisKey);
      }
      if (prev.length >= MAX_SELECTED_SERIES) return prev;
      return [...prev, analysisKey];
    });
  };

  const selectedSeries = useMemo(
    () =>
      selectedKeys
        .map((key) => seriesOptions.find((item) => item.analysisKey === key))
        .filter((item): item is NonNullable<typeof item> => item != null),
    [selectedKeys, seriesOptions],
  );

  const metricTypes = useMemo(
    () => [...new Set(selectedSeries.map((item) => item.type))],
    [selectedSeries],
  );
  const pairs = useMemo(() => buildPairs(selectedKeys), [selectedKeys]);

  const periodsValid = [smaPeriod, emaPeriod].every(
    (period) => Number.isSafeInteger(Number(period)) && Number(period) >= 1,
  );
  const sigmaValid = Number.isFinite(sigma) && sigma > 0;
  const bucketValid = Number.isSafeInteger(bucketSeconds) && bucketSeconds >= 1;
  const customRangeValid =
    preset !== "custom" ||
    (() => {
      const from = fromDatetimeLocalValue(customFrom);
      const to = fromDatetimeLocalValue(customTo);
      return Number.isFinite(from) && Number.isFinite(to) && to > from;
    })();

  const canRun = Boolean(
    agentId &&
    selectedSeries.length >= 2 &&
    periodsValid &&
    sigmaValid &&
    bucketValid &&
    customRangeValid,
  );

  const onRun = async (operation: "analysis" | "report") => {
    if (!agentId || !canRun || loading) return;

    const range =
      preset === "custom"
        ? { from: fromDatetimeLocalValue(customFrom), to: fromDatetimeLocalValue(customTo) }
        : defaultHistoryRangeForAgent(selectedAgent, PRESET_MS[preset]);
    if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from)
      return;

    const sma = Number(smaPeriod);
    const ema = Number(emaPeriod);
    if (operation === "analysis") {
      setSubmittedOptions({ smaPeriod: sma, emaPeriod: ema, sigma, bucketSeconds });
    }

    await run(
      baseUrl,
      agentId,
      {
        from: toRFC3339(range.from),
        to: toRFC3339(range.to),
        metric_types: metricTypes,
        bucket_seconds: bucketSeconds,
        sigma,
        min_points: 8,
        sma_period: sma,
        ema_period: ema,
        pairs,
      },
      operation,
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <Card className="gap-4 p-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Field id="multi-metric-agent" label="Agent" className="sm:col-span-2 lg:col-span-1">
            <AgentSelect
              id="multi-metric-agent"
              agents={agents}
              value={agentId ?? ""}
              onValueChange={(value) => {
                if (value) selectAgent(value);
              }}
            />
          </Field>

          <Field id="multi-metric-bucket" label="Bucket (s)">
            <Input
              id="multi-metric-bucket"
              type="number"
              min={1}
              value={bucketSeconds}
              aria-invalid={!bucketValid}
              onChange={(e) => setBucketSeconds(Number(e.target.value))}
            />
          </Field>

          <Field id="multi-metric-sigma" label="Sigma (z-score)">
            <Input
              id="multi-metric-sigma"
              type="number"
              min={0.1}
              step={0.1}
              value={sigma}
              aria-invalid={!sigmaValid}
              onChange={(e) => setSigma(Number(e.target.value))}
            />
          </Field>

          <Field id="multi-metric-sma" label="SMA period">
            <Input
              id="multi-metric-sma"
              type="number"
              min={1}
              step={1}
              value={smaPeriod}
              aria-invalid={!periodsValid}
              onChange={(e) => setSmaPeriod(e.target.value)}
            />
          </Field>

          <Field id="multi-metric-ema" label="EMA period">
            <Input
              id="multi-metric-ema"
              type="number"
              min={1}
              step={1}
              value={emaPeriod}
              aria-invalid={!periodsValid}
              onChange={(e) => setEmaPeriod(e.target.value)}
            />
          </Field>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Label className="text-[10px] tracking-wide text-muted-foreground uppercase">
              Metrics (select 2–{MAX_SELECTED_SERIES})
            </Label>
            <Badge
              variant={selectedKeys.length > 0 ? "default" : "outline"}
              className="text-[10px] tabular-nums"
            >
              {selectedKeys.length} selected · {pairs.length}{" "}
              {pairs.length === 1 ? "pair" : "pairs"}
            </Badge>
          </div>
          {seriesOptions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {offline
                ? offlineLoading
                  ? "Loading recorded metric series from history…"
                  : (offlineNotice ?? "No recorded metric series found in this window.")
                : "Waiting for live metric series from the selected agent…"}
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {seriesOptions.map((item) => {
                const selected = selectedKeys.includes(item.analysisKey);
                const disabled = !selected && selectedKeys.length >= MAX_SELECTED_SERIES;
                const gpu =
                  item.category === "gpu" ? gpuGroupByDeviceId.get(item.deviceId) : undefined;
                const chipLabel =
                  gpu && hasMultipleGpus
                    ? `${gpu.label} · ${item.label}`
                    : formatAnalysisKeyLabel(item.analysisKey);
                return (
                  <Button
                    key={item.key}
                    type="button"
                    size="xs"
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    disabled={disabled}
                    title={gpu?.pciAddress ? formatGpuTitle(gpu) : undefined}
                    className={cn(
                      selected && "font-semibold shadow-sm ring-1 ring-primary/40",
                      !selected && "text-muted-foreground",
                    )}
                    onClick={() => toggleSeries(item.analysisKey)}
                  >
                    {selected ? <CheckIcon weight="bold" data-icon="inline-start" /> : null}
                    {gpu && hasMultipleGpus && (
                      <span
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: gpu.color }}
                        aria-hidden
                      />
                    )}
                    {chipLabel}
                  </Button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {(["15m", "1h", "6h", "24h", "custom"] as const).map((p) => (
              <Button
                key={p}
                type="button"
                size="xs"
                variant={preset === p ? "secondary" : "outline"}
                onClick={() => {
                  setPreset(p);
                  if (p !== "custom") {
                    const range = defaultHistoryRangeForAgent(selectedAgent, PRESET_MS[p]);
                    setCustomFrom(toDatetimeLocalValue(range.from));
                    setCustomTo(toDatetimeLocalValue(range.to));
                  }
                }}
              >
                {p === "custom" ? "Custom" : `Last ${p}`}
              </Button>
            ))}
          </div>

          {preset === "custom" && (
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
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={Boolean(loading) || !canRun}
            onClick={() => onRun("analysis")}
          >
            {loading === "analysis" ? "Analyzing…" : "Run analysis"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={Boolean(loading) || !canRun}
            onClick={() => onRun("report")}
          >
            {loading === "report" ? "Generating…" : "Download PDF"}
          </Button>
        </div>

        {selectedSeries.length < 2 && seriesOptions.length >= 2 && (
          <p className="text-xs text-muted-foreground">
            Select at least two metrics to run correlation and comparison analysis.
          </p>
        )}
        {!periodsValid && (
          <p className="text-xs text-destructive">
            SMA and EMA periods must be positive whole numbers.
          </p>
        )}
        {!sigmaValid && <p className="text-xs text-destructive">Sigma must be greater than 0.</p>}
        {!bucketValid && (
          <p className="text-xs text-destructive">Bucket size must be a positive whole number.</p>
        )}
        {!customRangeValid && (
          <p className="text-xs text-destructive">Check custom From/To date range.</p>
        )}
      </Card>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {result && (
        <Card className="gap-4 p-4">
          <AnalysisResults
            result={result}
            smaPeriod={submittedOptions?.smaPeriod ?? Number(smaPeriod)}
            emaPeriod={submittedOptions?.emaPeriod ?? Number(emaPeriod)}
            sigma={submittedOptions?.sigma ?? sigma}
            bucketSeconds={submittedOptions?.bucketSeconds ?? bucketSeconds}
          />
        </Card>
      )}
    </div>
  );
}

function Field({
  id,
  label,
  className,
  children,
}: {
  id: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`flex flex-col gap-1.5 ${className ?? ""}`}>
      <Label htmlFor={id} className="text-[10px] tracking-wide text-muted-foreground uppercase">
        {label}
      </Label>
      {children}
    </div>
  );
}
