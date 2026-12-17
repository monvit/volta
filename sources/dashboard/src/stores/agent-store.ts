import { create } from "zustand";
import type { Agent } from "@/api/client";
import { isAgentOnline } from "@/lib/agents";

interface AgentActions {
  /** Replaces the agent list, keeping the current selection if still present, else preferring the first online agent. */
  setAgents: (agents: Agent[]) => void;
  /** Updates a single agent in place (e.g. after renaming its alias). */
  upsertAgent: (agent: Agent) => void;
  selectAgent: (id: string | null) => void;
}

interface AgentState {
  agents: Agent[];
  selectedAgentId: string | null;
  actions: AgentActions;
}

const useAgentStore = create<AgentState>((set, get) => ({
  agents: [],
  selectedAgentId: null,
  actions: {
    setAgents: (agents) => {
      const current = get().selectedAgentId;
      const keep = current !== null && agents.some((a) => a.id === current);
      const fallback = agents.find(isAgentOnline)?.id ?? agents[0]?.id ?? null;
      set({ agents, selectedAgentId: keep ? current : fallback });
    },
    upsertAgent: (agent) => {
      set((state) => {
        const exists = state.agents.some((a) => a.id === agent.id);
        return {
          agents: exists
            ? state.agents.map((a) => (a.id === agent.id ? agent : a))
            : [...state.agents, agent],
        };
      });
    },
    selectAgent: (id) => set({ selectedAgentId: id }),
  },
}));

export const useAgents = () => useAgentStore((s) => s.agents);
export const useSelectedAgentId = () => useAgentStore((s) => s.selectedAgentId);
export const useSelectedAgent = () =>
  useAgentStore((s) => s.agents.find((a) => a.id === s.selectedAgentId) ?? null);
export const useAgentActions = () => useAgentStore((s) => s.actions);

/** Stable action handle for non-React callers (connection flow, stream hook). */
export const agentActions = useAgentStore.getState().actions;
