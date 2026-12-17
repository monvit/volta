import type { ReactNode } from "react";
import { InfoIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

export type CalloutTone = "note" | "warning" | "error";

const TONE_STYLES: Record<CalloutTone, { container: string; icon: string }> = {
  note: {
    container: "border-l-sky-500 bg-sky-500/8 text-foreground",
    icon: "text-sky-600 dark:text-sky-400",
  },
  warning: {
    container: "border-l-amber-500 bg-amber-500/10 text-foreground",
    icon: "text-amber-600 dark:text-amber-400",
  },
  error: {
    container: "border-l-destructive bg-destructive/10 text-destructive",
    icon: "text-destructive",
  },
};

interface CalloutProps {
  tone?: CalloutTone;
  action?: ReactNode;
  className?: string;
  title?: string;
  children: ReactNode;
}

/** GitHub-style left-accent callout with minimal chrome (no 4-sided box border). */
export function Callout({ tone = "note", action, className, title, children }: CalloutProps) {
  const style = TONE_STYLES[tone];
  const Icon = tone === "warning" || tone === "error" ? WarningCircleIcon : InfoIcon;

  return (
    <div
      role={tone === "error" || tone === "warning" ? "alert" : "status"}
      title={title}
      className={cn(
        "flex items-center gap-2.5 border-l-[3px] px-3 py-2 text-xs",
        style.container,
        className,
      )}
    >
      <Icon className={cn("size-4 shrink-0", style.icon)} aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
      {action ? <div className="ml-auto shrink-0">{action}</div> : null}
    </div>
  );
}
