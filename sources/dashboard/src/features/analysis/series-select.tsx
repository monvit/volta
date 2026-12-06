import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatAnalysisKeyLabel } from "@/lib/analysis";

interface SeriesOption {
  key: string;
  analysisKey: string;
}

export function SeriesSelect({
  id,
  value,
  onValueChange,
  options,
  emptyLabel,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SeriesOption[];
  emptyLabel?: string;
}) {
  const showEmpty = Boolean(emptyLabel) && value === "";
  const items = [
    ...(showEmpty ? [{ value: "", label: emptyLabel }] : []),
    ...options.map((item) => ({
      value: item.analysisKey,
      label: formatAnalysisKeyLabel(item.analysisKey),
    })),
  ];

  return (
    <Select
      value={value}
      items={items}
      onValueChange={(next) => {
        if (next != null) onValueChange(next);
      }}
    >
      <SelectTrigger id={id}>
        <SelectValue placeholder={emptyLabel} />
      </SelectTrigger>
      <SelectContent>
        {showEmpty && <SelectItem value="">{emptyLabel}</SelectItem>}
        {options.map((item) => (
          <SelectItem key={item.key} value={item.analysisKey}>
            {formatAnalysisKeyLabel(item.analysisKey)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
