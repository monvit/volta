import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { LiveSeries } from "@/stores/metrics-store";

export type View = "dashboard" | "detail" | "compare";
export type CompareMode = "time-shift" | "multi-agent" | "multi-metric";
export type GpuGroupMode = "gpu" | "metric";

interface UiActions {
  setView: (view: View) => void;
  openDetail: (seriesKey: string, agentId: string, snapshot?: LiveSeries) => void;
  setCompareMode: (mode: CompareMode) => void;
  openCompareMetrics: (analysisKey: string) => void;
  setGpuGroupMode: (mode: GpuGroupMode) => void;
  toggleCategoryCollapsed: (categoryId: string) => void;
  toggleGpuCollapsed: (deviceId: string) => void;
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
  gpuGroupMode: GpuGroupMode;
  collapsedCategories: string[];
  collapsedGpus: string[];
  sidebarCollapsed: boolean;
  showOfflineAgents: boolean;
  actions: UiActions;
}

function toggleInList(list: readonly string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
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
      gpuGroupMode: "gpu",
      collapsedCategories: [],
      collapsedGpus: [],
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
        setGpuGroupMode: (gpuGroupMode) => set({ gpuGroupMode }),
        toggleCategoryCollapsed: (categoryId) =>
          set((s) => ({ collapsedCategories: toggleInList(s.collapsedCategories, categoryId) })),
        toggleGpuCollapsed: (deviceId) =>
          set((s) => ({ collapsedGpus: toggleInList(s.collapsedGpus, deviceId) })),
        toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
        toggleShowOfflineAgents: () => set((s) => ({ showOfflineAgents: !s.showOfflineAgents })),
      },
    }),
    {
      name: "volta.ui",
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        gpuGroupMode: state.gpuGroupMode,
        collapsedCategories: state.collapsedCategories,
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
export const useGpuGroupMode = () => useUiStore((s) => s.gpuGroupMode);
export const useCollapsedCategories = () => useUiStore((s) => s.collapsedCategories);
export const useCollapsedGpus = () => useUiStore((s) => s.collapsedGpus);
export const useSidebarCollapsed = () => useUiStore((s) => s.sidebarCollapsed);
export const useShowOfflineAgents = () => useUiStore((s) => s.showOfflineAgents);
export const useUiActions = () => useUiStore((s) => s.actions);
