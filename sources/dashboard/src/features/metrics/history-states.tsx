import type { ReactNode } from "react";
import { Callout } from "@/components/ui/callout";
import { formatLastSeen } from "@/lib/agents";
import { cn } from "@/lib/utils";

/** Minimal slashed-database illustration for DB-disabled historical empty states. */
function DatabaseDisabledGraphic() {
  return (
    <svg
      width="96"
      height="84"
      viewBox="0 0 64 56"
      fill="none"
      aria-hidden="true"
      className="text-muted-foreground"
    >
      <ellipse
        cx="32"
        cy="13"
        rx="18"
        ry="6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeOpacity="0.7"
      />
      <path
        d="M14 13v11c0 3.3 8.1 6 18 6s18-2.7 18-6V13"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeOpacity="0.55"
      />
      <path
        d="M14 24v11c0 3.3 8.1 6 18 6s18-2.7 18-6V24"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeOpacity="0.4"
      />
      <path
        d="M12 45 52 7"
        className="stroke-amber-500 dark:stroke-amber-400"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function OfflineBanner({
  lastSeenMs,
  subtitle,
}: {
  lastSeenMs: number | null;
  subtitle?: string;
}) {
  const relative = formatLastSeen(lastSeenMs);
  const exact = lastSeenMs != null ? new Date(lastSeenMs).toLocaleString() : undefined;

  return (
    <Callout tone="note" title={exact ? `Last seen ${exact}` : undefined}>
      <span className="font-medium">Offline</span>
      <span className="text-muted-foreground">
        {subtitle ? ` · ${subtitle}` : ""}
        {relative ? ` · Last seen ${relative}` : ""}
      </span>
    </Callout>
  );
}

export function DatabaseDisabledState({
  description,
  calloutSuffix,
  action,
  className,
}: {
  description: string;
  calloutSuffix: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-[60vh] flex-1 flex-col items-center justify-center gap-5 px-4 text-center",
        className,
      )}
    >
      <DatabaseDisabledGraphic />
      <div className="flex flex-col items-center gap-1.5">
        <h2 className="font-heading text-base font-medium text-foreground">
          Historical storage is disabled
        </h2>
        <p className="max-w-md text-xs text-muted-foreground">{description}</p>
      </div>
      <Callout
        tone="warning"
        className="w-full max-w-lg px-4 py-3 text-left text-[13px]/relaxed"
        action={action}
      >
        Enable{" "}
        <code className="bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
          [db] enabled = true
        </code>{" "}
        {calloutSuffix}
      </Callout>
    </div>
  );
}
