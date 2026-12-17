import { create } from "zustand";
import { persist } from "zustand/middleware";

export type View = "dashboard" | "detail" | "compare";
export type CompareMode = "time-shift" | "multi-agent" | "multi-metric";
export type GpuGroupMode = "gpu" | "metric";

interface UiActions {
  setView: (view: View) => void;
  openDetail: (seriesKey: string) => void;
  setCompareMode: (mode: CompareMode) => void;
  openCompareMetrics: (analysisKey: string) => void;
  setGpuGroupMode: (mode: GpuGroupMode) => void;
  toggleCategoryCollapsed: (categoryId: string) => void;
  toggleGpuCollapsed: (deviceId: string) => void;
  expandGpu: (deviceId: string) => void;
  toggleSidebar: () => void;
}

interface UiState {
  view: View;
  /** Series key (see `lib/metrics.ts#seriesKey`) shown on the detail page. */
  detailSeriesKey: string | null;
  compareMode: CompareMode;
  compareInitialSeriesKey: string | null;
  gpuGroupMode: GpuGroupMode;
  collapsedCategories: string[];
  collapsedGpus: string[];
  sidebarCollapsed: boolean;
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
      compareMode: "time-shift",
      compareInitialSeriesKey: null,
      gpuGroupMode: "gpu",
      collapsedCategories: [],
      collapsedGpus: [],
      sidebarCollapsed: false,
      actions: {
        setView: (view) => set({ view }),
        openDetail: (seriesKey) => set({ view: "detail", detailSeriesKey: seriesKey }),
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
        expandGpu: (deviceId) =>
          set((s) => ({
            collapsedGpus: s.collapsedGpus.includes(deviceId)
              ? s.collapsedGpus.filter((x) => x !== deviceId)
              : s.collapsedGpus,
          })),
        toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      },
    }),
    {
      name: "volta.ui",
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        gpuGroupMode: state.gpuGroupMode,
        collapsedCategories: state.collapsedCategories,
      }),
    },
  ),
);

export const useView = () => useUiStore((s) => s.view);
export const useDetailSeriesKey = () => useUiStore((s) => s.detailSeriesKey);
export const useCompareMode = () => useUiStore((s) => s.compareMode);
export const useCompareInitialSeriesKey = () => useUiStore((s) => s.compareInitialSeriesKey);
export const useGpuGroupMode = () => useUiStore((s) => s.gpuGroupMode);
export const useCollapsedCategories = () => useUiStore((s) => s.collapsedCategories);
export const useCollapsedGpus = () => useUiStore((s) => s.collapsedGpus);
export const useSidebarCollapsed = () => useUiStore((s) => s.sidebarCollapsed);
export const useUiActions = () => useUiStore((s) => s.actions);
