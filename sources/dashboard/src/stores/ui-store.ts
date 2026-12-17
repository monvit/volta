import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { LiveSeries } from "@/stores/metrics-store";

export type View = "dashboard" | "detail" | "compare";
export type CompareMode = "time-shift" | "multi-agent" | "multi-metric";

interface UiActions {
  setView: (view: View) => void;
  openDetail: (seriesKey: string, agentId: string, snapshot?: LiveSeries) => void;
  setCompareMode: (mode: CompareMode) => void;
  openCompareMetrics: (analysisKey: string) => void;
  toggleSidebar: () => void;
  toggleShowOfflineAgents: () => void;
}

interface UiState {
  view: View;
  /** Series key (see `lib/metrics.ts#seriesKey`) shown on the detail page. */
  detailSeriesKey: string | null;
  /** Agent ID that owns `detailSeriesSnapshot`, preventing cross-agent snapshot reuse. */
  detailSeriesAgentId: string | null;
  /** Fallback series metadata used when opening a historical/offline metric detail. */
  detailSeriesSnapshot: LiveSeries | null;
  compareMode: CompareMode;
  compareInitialSeriesKey: string | null;
  sidebarCollapsed: boolean;
  showOfflineAgents: boolean;
  actions: UiActions;
}

const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      view: "dashboard",
      detailSeriesKey: null,
      detailSeriesAgentId: null,
      detailSeriesSnapshot: null,
      compareMode: "time-shift",
      compareInitialSeriesKey: null,
      sidebarCollapsed: false,
      showOfflineAgents: true,
      actions: {
        setView: (view) => set({ view }),
        openDetail: (seriesKey, agentId, snapshot) =>
          set({
            view: "detail",
            detailSeriesKey: seriesKey,
            detailSeriesAgentId: agentId,
            detailSeriesSnapshot: snapshot ?? null,
          }),
        setCompareMode: (compareMode) => set({ compareMode }),
        openCompareMetrics: (analysisKey) =>
          set({
            view: "compare",
            compareMode: "multi-metric",
            compareInitialSeriesKey: analysisKey,
          }),
        toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
        toggleShowOfflineAgents: () => set((s) => ({ showOfflineAgents: !s.showOfflineAgents })),
      },
    }),
    {
      name: "volta.ui",
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        showOfflineAgents: state.showOfflineAgents,
      }),
    },
  ),
);

export const useView = () => useUiStore((s) => s.view);
export const useDetailSeriesKey = () => useUiStore((s) => s.detailSeriesKey);
export const useDetailSeriesAgentId = () => useUiStore((s) => s.detailSeriesAgentId);
export const useDetailSeriesSnapshot = () => useUiStore((s) => s.detailSeriesSnapshot);
export const useCompareMode = () => useUiStore((s) => s.compareMode);
export const useCompareInitialSeriesKey = () => useUiStore((s) => s.compareInitialSeriesKey);
export const useSidebarCollapsed = () => useUiStore((s) => s.sidebarCollapsed);
export const useShowOfflineAgents = () => useUiStore((s) => s.showOfflineAgents);
export const useUiActions = () => useUiStore((s) => s.actions);
