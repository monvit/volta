import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  SMOOTHING_WINDOWS,
  type SmoothingFilterMode,
  type SmoothingWindowSize,
} from "@/lib/filters";
import { cn } from "@/lib/utils";

export interface DetailChartFilterState {
  mode: SmoothingFilterMode;
  windowSize: SmoothingWindowSize;
  showRaw: boolean;
  showMean: boolean;
  showBand: boolean;
}

export const DEFAULT_DETAIL_CHART_FILTERS: DetailChartFilterState = {
  mode: "none",
  windowSize: 15,
  showRaw: true,
  showMean: false,
  showBand: false,
};

const MODES: { id: SmoothingFilterMode; label: string }[] = [
  { id: "none", label: "None" },
  { id: "sma", label: "SMA" },
  { id: "ema", label: "EMA" },
];

interface DetailChartFiltersProps {
  value: DetailChartFilterState;
  onChange: (next: DetailChartFilterState) => void;
  trailing?: ReactNode;
}

/** Compact toolbar for detail-chart smoothing and overlays. */
export function DetailChartFilters({ value, onChange, trailing }: DetailChartFiltersProps) {
  const smoothingActive = value.mode !== "none";

  const patch = (partial: Partial<DetailChartFilterState>) => onChange({ ...value, ...partial });

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <span className="text-[10px] tracking-wide text-muted-foreground uppercase">Filter</span>
      <div className="flex items-center gap-0.5">
        {MODES.map(({ id, label }) => (
          <Button
            key={id}
            type="button"
            size="xs"
            variant={value.mode === id ? "secondary" : "ghost"}
            aria-pressed={value.mode === id}
            onClick={() => patch({ mode: id })}
          >
            {label}
          </Button>
        ))}
      </div>

      {smoothingActive && (
        <>
          <span className="text-border">|</span>
          <span className="text-[10px] tracking-wide text-muted-foreground uppercase">Window</span>
          <div className="flex items-center gap-0.5">
            {SMOOTHING_WINDOWS.map((w) => (
              <Button
                key={w}
                type="button"
                size="xs"
                variant={value.windowSize === w ? "secondary" : "ghost"}
                aria-pressed={value.windowSize === w}
                className="min-w-8 tabular-nums"
                onClick={() => patch({ windowSize: w })}
              >
                {w}
              </Button>
            ))}
          </div>
        </>
      )}

      <span className="text-border">|</span>
      <div className="flex flex-wrap items-center gap-1">
        <ToggleChip
          label="Raw"
          pressed={value.showRaw}
          onPressedChange={(showRaw) => patch({ showRaw })}
        />
        <ToggleChip
          label="Mean"
          pressed={value.showMean}
          onPressedChange={(showMean) => patch({ showMean })}
        />
        <ToggleChip
          label="±1σ Band"
          pressed={value.showBand}
          onPressedChange={(showBand) => patch({ showBand })}
        />
      </div>
      {trailing ? <div className="ml-auto flex items-center">{trailing}</div> : null}
    </div>
  );
}

function ToggleChip({
  label,
  pressed,
  onPressedChange,
}: {
  label: string;
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant={pressed ? "outline" : "ghost"}
      aria-pressed={pressed}
      className={cn(!pressed && "text-muted-foreground")}
      onClick={() => onPressedChange(!pressed)}
    >
      {label}
    </Button>
  );
}
