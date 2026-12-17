import { useState } from "react";
import { CaretRightIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import type { Agent } from "@/api/client";
import { StatusDot } from "@/components/status-dot";
import { Input } from "@/components/ui/input";
import {
  agentDisplayName,
  agentHasFriendlyName,
  agentLastSeenMs,
  agentShortId,
  agentTooltip,
  formatLastSeen,
  isAgentOffline,
  isAgentOnline,
  matchesAgentQuery,
} from "@/lib/agents";
import { cn } from "@/lib/utils";
import { AgentStatus } from "@/proto/gen/types/agent_pb";
import { useAgentActions, useAgents, useSelectedAgentId } from "@/stores/agent-store";
import { useShowOfflineAgents, useUiActions } from "@/stores/ui-store";

function toneForStatus(status: AgentStatus) {
  switch (status) {
    case AgentStatus.CONNECTED:
    case AgentStatus.STREAMING:
      return "online";
    case AgentStatus.DISCONNECTED:
      return "offline";
    default:
      return "idle";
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
  const offline = isAgentOffline(agent);
  const friendly = agentHasFriendlyName(agent);
  const displayName = agentDisplayName(agent);
  const lastSeen = offline ? formatLastSeen(agentLastSeenMs(agent)) : null;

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
        <span
          className={cn(
            "truncate",
            friendly ? "font-medium" : "font-mono",
            offline && "opacity-75",
          )}
        >
          {displayName}
        </span>
        {(friendly || offline) && (
          <span className="truncate font-mono text-[10px] text-muted-foreground/75">
            {friendly ? agentShortId(agent.id) : ""}
            {friendly && offline ? " · " : ""}
            {offline ? (lastSeen ? lastSeen : "offline") : ""}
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
  const showOffline = useShowOfflineAgents();
  const { toggleShowOfflineAgents } = useUiActions();

  const [query, setQuery] = useState("");
  const hasQuery = query.trim().length > 0;

  const filtered = agents.filter((a) => matchesAgentQuery(a, query));
  const online = filtered.filter(isAgentOnline);
  const offline = filtered.filter(isAgentOffline);
  const offlineExpanded = hasQuery || showOffline;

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
          <p className="px-2 py-3 text-xs text-muted-foreground">No agents known.</p>
        )}
        {agents.length > 0 && filtered.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted-foreground">No match for “{query}”.</p>
        )}
        {agents.length > 0 && filtered.length > 0 && online.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted-foreground">No online agents.</p>
        )}

        {online.map((agent) => (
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

      {offline.length > 0 && (
        <div
          className={cn(
            "flex min-h-0 shrink-0 flex-col border-t border-border pt-1.5",
            online.length > 0 ? "max-h-[45%]" : "max-h-[75%]",
          )}
        >
          <button
            type="button"
            onClick={toggleShowOfflineAgents}
            aria-expanded={offlineExpanded}
            className="flex w-full shrink-0 items-center gap-1.5 px-1.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <CaretRightIcon
              className={cn("size-3 shrink-0 transition-transform", offlineExpanded && "rotate-90")}
            />
            <StatusDot tone="offline" />
            <span>Offline</span>
            <span className="ml-auto bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground tabular-nums">
              {offline.length}
            </span>
          </button>

          {offlineExpanded && (
            <div className="-mr-1 mt-0.5 flex min-h-0 flex-col gap-px overflow-y-auto pr-1">
              {offline.map((agent) => (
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
          )}
        </div>
      )}
    </div>
  );
}
