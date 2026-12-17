export const MAX_ALIAS_LENGTH = 64;

export interface AgentLike {
  id: string;
  status: number;
  hostname?: string;
  alias?: string;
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

export function agentTooltip(agent: Pick<AgentLike, "id" | "alias" | "hostname">): string {
  const lines: string[] = [];
  const alias = agent.alias?.trim();
  const hostname = agent.hostname?.trim();
  if (alias) lines.push(`Alias: ${alias}`);
  if (hostname) lines.push(`Hostname: ${hostname}`);
  lines.push(`ID: ${agent.id}`);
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
