import type { FormEvent } from "react";
import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const HISTORY_RANGE_PRESETS = [
  { label: "15m", ms: 15 * 60_000 },
  { label: "1h", ms: 60 * 60_000 },
  { label: "6h", ms: 6 * 60 * 60_000 },
  { label: "24h", ms: 24 * 60 * 60_000 },
  { label: "7d", ms: 7 * 24 * 60 * 60_000 },
] as const;

export interface HistoryRangeBarProps {
  activePresetMs: number;
  fromLocal: string;
  toLocal: string;
  loading?: boolean;
  onSelectPreset: (ms: number) => void;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  onSubmit: () => void;
}

/** Flat history toolbar (presets + custom From/To + Refresh) used by the Detail view. */
export function HistoryRangeBar({
  activePresetMs,
  fromLocal,
  toLocal,
  loading = false,
  onSelectPreset,
  onFromChange,
  onToChange,
  onSubmit,
}: HistoryRangeBarProps) {
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-wrap items-end gap-2.5 border-b border-border pb-3"
    >
      <div className="flex flex-wrap gap-1">
        {HISTORY_RANGE_PRESETS.map(({ label, ms }) => (
          <Button
            key={label}
            type="button"
            variant={activePresetMs === ms ? "secondary" : "outline"}
            size="xs"
            onClick={() => onSelectPreset(ms)}
          >
            {label}
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label className="text-[10px] text-muted-foreground">From</Label>
          <Input
            type="datetime-local"
            value={fromLocal}
            onChange={(e) => onFromChange(e.target.value)}
            aria-label="History start time"
            className="h-7 w-44 font-mono text-[11px]"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label className="text-[10px] text-muted-foreground">To</Label>
          <Input
            type="datetime-local"
            value={toLocal}
            onChange={(e) => onToChange(e.target.value)}
            aria-label="History end time"
            className="h-7 w-44 font-mono text-[11px]"
          />
        </div>
      </div>

      <Button type="submit" size="xs" variant="outline" className="ml-auto h-7" disabled={loading}>
        <ArrowsClockwiseIcon className={loading ? "animate-spin" : undefined} />
        Refresh
      </Button>
    </form>
  );
}
