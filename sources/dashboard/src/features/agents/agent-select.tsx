import { useMemo } from "react";
import type { Agent } from "@/api/client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { agentHasFriendlyName, disambiguatedAgentLabels, isAgentOffline } from "@/lib/agents";
import { cn } from "@/lib/utils";

interface AgentSelectProps {
  id: string;
  agents: readonly Agent[];
  value: string;
  labels?: Map<string, string>;
  onValueChange: (value: string) => void;
}

export function AgentSelect({ id, agents, value, labels, onValueChange }: AgentSelectProps) {
  const computedLabels = useMemo(
    () => labels ?? disambiguatedAgentLabels(agents),
    [labels, agents],
  );
  const selectedAgent = agents.find((a) => a.id === value) ?? null;

  const formatLabel = (agent: Agent) => {
    const label = computedLabels.get(agent.id) ?? agent.id;
    return isAgentOffline(agent) ? `${label} (offline)` : label;
  };

  return (
    <Select
      value={value}
      items={
        agents.length === 0
          ? [{ value: "", label: "No agents" }]
          : agents.map((agent) => ({ value: agent.id, label: formatLabel(agent) }))
      }
      onValueChange={(next) => {
        if (next != null) onValueChange(next);
      }}
    >
      <SelectTrigger
        id={id}
        className={cn(selectedAgent && !agentHasFriendlyName(selectedAgent) && "font-mono")}
      >
        <SelectValue placeholder="No agents" />
      </SelectTrigger>
      <SelectContent>
        {agents.length === 0 && <SelectItem value="">No agents</SelectItem>}
        {agents.map((agent) => (
          <SelectItem
            key={agent.id}
            value={agent.id}
            className={cn(!agentHasFriendlyName(agent) && "font-mono")}
          >
            {formatLabel(agent)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
