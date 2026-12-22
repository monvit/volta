import { fromJson } from "@bufbuild/protobuf";
import { AgentSchema, ListAgentsResponseSchema, type Agent } from "@/proto/gen/types/agent_pb";
import type { AnalysisRequestPayload, AnalysisResult } from "@/lib/analysis";

export type { Agent };

const trimTrailingSlash = (url: string) => url.replace(/\/+$/, "");

export function apiUrl(baseUrl: string, path: string) {
  return `${trimTrailingSlash(baseUrl)}${path}`;
}

export function wsUrl(baseUrl: string, agentId: string) {
  const origin = trimTrailingSlash(baseUrl) || window.location.origin;

  const url = new URL(origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = `agent_id=${encodeURIComponent(agentId)}`;

  return url.toString();
}

/** List known agents (connected and previously seen offline agents). */
export async function fetchAgents(baseUrl: string, signal?: AbortSignal) {
  const url = apiUrl(baseUrl, "/api/agents");
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal,
  });

  if (!res.ok) {
    throw new Error(`Server returned ${res.status} ${res.statusText}`);
  }

  const json = await res.json();
  const listAgentsResponse = fromJson(ListAgentsResponseSchema, json, {
    ignoreUnknownFields: true,
  });
  return listAgentsResponse.agents;
}

/** Set or clear (empty string) a server-side alias override for an agent. */
export async function updateAgentAlias(
  baseUrl: string,
  agentId: string,
  alias: string,
  signal?: AbortSignal,
): Promise<Agent> {
  const url = apiUrl(baseUrl, `/api/agents/${encodeURIComponent(agentId)}`);
  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ alias }),
    signal,
  });

  if (!res.ok) {
    const detail = (await res.text()).trim();
    throw new Error(detail || `Failed to update alias (${res.status})`);
  }

  const json = await res.json();
  return fromJson(AgentSchema, json, { ignoreUnknownFields: true });
}

/** Analyse stored metrics for an agent through the server's Analysis sidecar. */
export async function runAnalysis(
  baseUrl: string,
  agentId: string,
  request: AnalysisRequestPayload,
  signal?: AbortSignal,
) {
  const res = await postAnalysis(baseUrl, agentId, request, "analyze", signal);
  return (await res.json()) as AnalysisResult;
}

export async function fetchAnalysisReport(
  baseUrl: string,
  agentId: string,
  request: AnalysisRequestPayload,
  signal?: AbortSignal,
) {
  const res = await postAnalysis(baseUrl, agentId, request, "report", signal);
  if (res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/pdf") {
    throw new Error("Server did not return a PDF report");
  }
  return res.blob();
}

async function postAnalysis(
  baseUrl: string,
  agentId: string,
  request: AnalysisRequestPayload,
  endpoint: "analyze" | "report",
  signal?: AbortSignal,
) {
  const url = apiUrl(baseUrl, `/api/agents/${encodeURIComponent(agentId)}/${endpoint}`);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: endpoint === "report" ? "application/pdf" : "application/json",
    },
    body: JSON.stringify(request),
    signal,
  });

  if (!res.ok) {
    const detail = (await res.text()).trim();
    const operation = endpoint === "report" ? "PDF download" : "Analysis";
    throw new Error(detail || `${operation} failed (${res.status})`);
  }

  return res;
}

export interface AgentMetricPoint {
  ts: string;
  agent_id: string;
  metric_type: number;
  device_id?: string | null;
  value: number;
}

export class MetricsUnavailableError extends Error {
  constructor() {
    super("Historical metrics are unavailable (database disabled).");
    this.name = "MetricsUnavailableError";
  }
}

export interface FetchAgentMetricsOptions {
  from: string;
  to: string;
  metricType?: number;
  deviceId?: string;
  limit?: number;
  newest?: boolean;
  /** Newest raw samples to keep for each (metric, device) series. */
  perSeriesLimit?: number;
  signal?: AbortSignal;
}

export interface AgentSeriesKey {
  metric_type: number;
  device_id?: string | null;
}

/** Distinct (metric_type, device_id) series present for one agent in a time window. */
export async function fetchAgentSeries(
  baseUrl: string,
  agentId: string,
  { from, to, signal }: { from: string; to: string; signal?: AbortSignal },
): Promise<AgentSeriesKey[]> {
  const params = new URLSearchParams({ from, to });
  const url = apiUrl(
    baseUrl,
    `/api/agents/${encodeURIComponent(agentId)}/series?${params.toString()}`,
  );
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal,
  });

  if (res.status === 503) {
    throw new MetricsUnavailableError();
  }

  if (!res.ok) {
    throw new Error(`Series request failed (${res.status} ${res.statusText})`);
  }

  const json = (await res.json()) as { series?: AgentSeriesKey[] | null };
  return json.series ?? [];
}

/** Historical metric samples for one agent (all metrics or a single metric type). */
export async function fetchAgentMetrics(
  baseUrl: string,
  agentId: string,
  {
    from,
    to,
    metricType,
    deviceId,
    limit,
    newest,
    perSeriesLimit,
    signal,
  }: FetchAgentMetricsOptions,
): Promise<AgentMetricPoint[]> {
  const params = new URLSearchParams({
    from,
    to,
  });
  if (metricType != null) params.set("metric_type", String(metricType));
  if (deviceId) params.set("device_id", deviceId);
  if (limit != null) params.set("limit", String(limit));
  if (newest) params.set("newest", "true");
  if (perSeriesLimit != null && perSeriesLimit > 0) {
    params.set("per_series_limit", String(Math.round(perSeriesLimit)));
  }

  const url = apiUrl(
    baseUrl,
    `/api/agents/${encodeURIComponent(agentId)}/metrics?${params.toString()}`,
  );
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal,
  });

  if (res.status === 503) {
    throw new MetricsUnavailableError();
  }

  if (!res.ok) {
    throw new Error(`Metrics request failed (${res.status} ${res.statusText})`);
  }

  const json = (await res.json()) as { points?: AgentMetricPoint[] | null };
  return json.points ?? [];
}

/** Ask an agent to begin streaming.
 * Subscribe to /ws first so no opening batches are missed.
 **/
export async function startStream(baseUrl: string, agentId: string) {
  const url = apiUrl(baseUrl, `/api/agents/${encodeURIComponent(agentId)}/stream`);

  const res = await fetch(url, {
    method: "POST",
  });

  if (!res.ok) {
    throw new Error(`Failed to start stream (${res.status})`);
  }
}
