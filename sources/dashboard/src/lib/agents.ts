export const MAX_ALIAS_LENGTH = 64;

const AGENT_STATUS_CONNECTED = 1;
const AGENT_STATUS_STREAMING = 3;

export interface AgentTimestampLike {
  seconds: bigint | number | string;
  nanos?: number;
}

export interface AgentLike {
  id: string;
  status: number;
  hostname?: string;
  alias?: string;
  lastSeen?: AgentTimestampLike;
}

export function isAgentOnline(agent: Pick<AgentLike, "status"> | null | undefined): boolean {
  return (
    agent != null &&
    (agent.status === AGENT_STATUS_CONNECTED || agent.status === AGENT_STATUS_STREAMING)
  );
}

export function isAgentOffline(agent: Pick<AgentLike, "status"> | null | undefined): boolean {
  return agent != null && !isAgentOnline(agent);
}

export function agentDisplayName(agent: Pick<AgentLike, "id" | "alias" | "hostname">): string {
  return agent.alias?.trim() || agent.hostname?.trim() || agent.id;
}

export function agentHasFriendlyName(agent: Pick<AgentLike, "alias" | "hostname">): boolean {
  return Boolean(agent.alias?.trim() || agent.hostname?.trim());
}

export function agentShortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

export function agentLastSeenMs(
  agent: Pick<AgentLike, "lastSeen"> | null | undefined,
): number | null {
  const ts = agent?.lastSeen;
  if (!ts) return null;
  const seconds = Number(ts.seconds);
  const nanos = ts.nanos ?? 0;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const ms = seconds * 1000 + Math.floor(nanos / 1_000_000);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function formatLastSeen(ms: number | null, nowMs = Date.now()): string | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  const diffMs = Math.max(0, nowMs - ms);
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}

export function agentTooltip(agent: AgentLike): string {
  const lines: string[] = [];
  const alias = agent.alias?.trim();
  const hostname = agent.hostname?.trim();
  if (alias) lines.push(`Alias: ${alias}`);
  if (hostname) lines.push(`Hostname: ${hostname}`);
  lines.push(`ID: ${agent.id}`);
  if (isAgentOnline(agent)) {
    lines.push("Status: Online");
  } else {
    const lastSeen = agentLastSeenMs(agent);
    lines.push(
      lastSeen != null
        ? `Status: Offline (last seen ${new Date(lastSeen).toLocaleString()})`
        : "Status: Offline",
    );
  }
  return lines.join("\n");
}

export function matchesAgentQuery(
  agent: Pick<AgentLike, "id" | "alias" | "hostname">,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    agent.id.toLowerCase().includes(q) ||
    (agent.alias?.toLowerCase().includes(q) ?? false) ||
    (agent.hostname?.toLowerCase().includes(q) ?? false)
  );
}

/**
 * Returns display labels for a set of agents, appending a short UUID suffix
 * only when two or more agents share the same display name.
 */
export function disambiguatedAgentLabels(
  agents: readonly Pick<AgentLike, "id" | "alias" | "hostname">[],
): Map<string, string> {
  const counts = new Map<string, number>();
  for (const agent of agents) {
    const label = agentDisplayName(agent);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const agent of agents) {
    const label = agentDisplayName(agent);
    out.set(
      agent.id,
      (counts.get(label) ?? 0) > 1 && label !== agent.id
        ? `${label} (${agentShortId(agent.id)})`
        : label,
    );
  }
  return out;
}

function isPrintableAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

const ASCII_TRIM_RE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g;
const OFFLINE_ANCHOR_PAD_MS = 60_000;

export function validateAliasInput(
  raw: string,
): { valid: true; value: string } | { valid: false; error: string } {
  const trimmed = raw.replace(ASCII_TRIM_RE, "");
  if (trimmed === "") {
    return { valid: true, value: "" };
  }
  if (trimmed.length > MAX_ALIAS_LENGTH || !isPrintableAscii(trimmed)) {
    return {
      valid: false,
      error: `Alias must be printable ASCII, at most ${MAX_ALIAS_LENGTH} characters.`,
    };
  }
  return { valid: true, value: trimmed };
}

/**
 * Anchors a history window's end timestamp. For offline agents with a recorded
 * `lastSeen`, returns a point shortly after `lastSeen` (clamped to `nowMs`) so
 * the user immediately sees stored samples instead of an empty recent window.
 */
export function historyAnchorMs(
  offline: boolean,
  lastSeenMs: number | null,
  nowMs = Date.now(),
): number {
  if (offline && lastSeenMs != null && lastSeenMs < nowMs) {
    return Math.min(nowMs, lastSeenMs + OFFLINE_ANCHOR_PAD_MS);
  }
  return nowMs;
}

export function defaultHistoryRangeForAgent(
  agent: Pick<AgentLike, "status" | "lastSeen"> | null | undefined,
  durationMs: number,
  nowMs = Date.now(),
): { from: number; to: number } {
  const to = historyAnchorMs(isAgentOffline(agent), agentLastSeenMs(agent), nowMs);
  return { from: to - durationMs, to };
}

/**
 * Anchors a multi-agent history window's end timestamp. When every selected
 * agent is offline, anchors shortly after the latest `lastSeen` among them.
 */
export function multiAgentHistoryAnchorMs(
  agents: readonly Pick<AgentLike, "id" | "status" | "lastSeen">[],
  selectedIds: readonly string[],
  nowMs = Date.now(),
): number {
  const selected = agents.filter((a) => selectedIds.includes(a.id));
  const allOffline = selected.length > 0 && selected.every(isAgentOffline);
  const lastSeenTimes = selected
    .map(agentLastSeenMs)
    .filter((ms): ms is number => ms != null && ms < nowMs);
  const maxLastSeen = lastSeenTimes.length > 0 ? Math.max(...lastSeenTimes) : null;
  return historyAnchorMs(allOffline, maxLastSeen, nowMs);
}
