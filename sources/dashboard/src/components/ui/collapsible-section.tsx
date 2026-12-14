import { useState, type ReactNode } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

interface CollapsibleSectionProps {
  title: string;
  badge?: ReactNode;
  meta?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}

export function CollapsibleSection({
  title,
  badge,
  meta,
  defaultOpen = true,
  children,
  className,
}: CollapsibleSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className={cn("border border-border", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-3 bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/50"
      >
        <div className="flex flex-wrap items-center gap-2">
          <CaretDownIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              !open && "-rotate-90",
            )}
          />
          <h4 className="font-heading text-xs font-medium tracking-wide uppercase">{title}</h4>
          {badge}
        </div>
        {meta && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
            {meta}
          </div>
        )}
      </button>
      {open && <div className="flex flex-col gap-3 border-t border-border p-3">{children}</div>}
    </section>
  );
}
