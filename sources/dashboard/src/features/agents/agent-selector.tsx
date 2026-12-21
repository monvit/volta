import { useState } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import type { Agent } from "@/api/client";
import { StatusDot } from "@/components/status-dot";
import { Input } from "@/components/ui/input";
import {
  agentDisplayName,
  agentHasFriendlyName,
  agentShortId,
  agentTooltip,
  matchesAgentQuery,
} from "@/lib/agents";
import { cn } from "@/lib/utils";
import { AgentStatus } from "@/proto/gen/types/agent_pb";
import { useAgentActions, useAgents, useSelectedAgentId } from "@/stores/agent-store";

function toneForStatus(status: AgentStatus) {
  switch (status) {
    case AgentStatus.CONNECTED:
    case AgentStatus.STREAMING:
      return "online" as const;
    case AgentStatus.DISCONNECTED:
      return "offline" as const;
    default:
      return "idle" as const;
  }
}

function AgentRow({
  agent,
  active,
  onSelect,
}: {
  agent: Agent;
  active: boolean;
  onSelect: (id: string) => void;
}) {
  const friendly = agentHasFriendlyName(agent);
  const displayName = agentDisplayName(agent);

  return (
    <button
      type="button"
      onClick={() => onSelect(agent.id)}
      title={agentTooltip(agent)}
      className={cn(
        "flex w-full shrink-0 items-center gap-2 px-2 py-1.5 text-left text-xs transition-colors",
        active
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
      )}
    >
      <StatusDot tone={toneForStatus(agent.status)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate", friendly ? "font-medium" : "font-mono")}>
          {displayName}
        </span>
        {friendly && (
          <span className="truncate font-mono text-[10px] text-muted-foreground/75">
            {agentShortId(agent.id)}
          </span>
        )}
      </div>
    </button>
  );
}

export function AgentSelector({ onAgentSelect }: { onAgentSelect?: () => void }) {
  const agents = useAgents();
  const selectedId = useSelectedAgentId();
  const { selectAgent } = useAgentActions();
  const [query, setQuery] = useState("");

  const filtered = agents.filter((a) => matchesAgentQuery(a, query));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
      <div className="relative shrink-0">
        <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by alias, host, ID"
          className="pl-7"
          aria-label="Filter agents"
        />
      </div>

      <div className="-mr-1 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto pr-1">
        {agents.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted-foreground">No agents connected.</p>
        )}
        {agents.length > 0 && filtered.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted-foreground">No match for “{query}”.</p>
        )}

        {filtered.map((agent) => (
          <AgentRow
            key={agent.id}
            agent={agent}
            active={agent.id === selectedId}
            onSelect={(id) => {
              selectAgent(id);
              onAgentSelect?.();
            }}
          />
        ))}
      </div>
    </div>
  );
}
