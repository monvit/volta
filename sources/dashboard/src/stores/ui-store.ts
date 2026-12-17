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
  toggleSidebar: () => void;
}

interface UiState {
  view: View;
  /** Series key (see `lib/metrics.ts#seriesKey`) shown on the detail page. */
  detailSeriesKey: string | null;
  compareMode: CompareMode;
  compareInitialSeriesKey: string | null;
  gpuGroupMode: GpuGroupMode;
  sidebarCollapsed: boolean;
  actions: UiActions;
}

const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      view: "dashboard",
      detailSeriesKey: null,
      compareMode: "time-shift",
      compareInitialSeriesKey: null,
      gpuGroupMode: "gpu",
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
        toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      },
    }),
    {
      name: "volta.ui",
      partialize: (state) => ({
        sidebarCollapsed: state.sidebarCollapsed,
        gpuGroupMode: state.gpuGroupMode,
      }),
    },
  ),
);

export const useView = () => useUiStore((s) => s.view);
export const useDetailSeriesKey = () => useUiStore((s) => s.detailSeriesKey);
export const useCompareMode = () => useUiStore((s) => s.compareMode);
export const useCompareInitialSeriesKey = () => useUiStore((s) => s.compareInitialSeriesKey);
export const useGpuGroupMode = () => useUiStore((s) => s.gpuGroupMode);
export const useSidebarCollapsed = () => useUiStore((s) => s.sidebarCollapsed);
export const useUiActions = () => useUiStore((s) => s.actions);
