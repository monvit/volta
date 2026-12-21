import { useState, type ReactNode } from "react";
import {
  ArrowsClockwiseIcon,
  ArrowsLeftRightIcon,
  CaretLeftIcon,
  ChartLineIcon,
  PulseIcon,
  SquaresFourIcon,
} from "@phosphor-icons/react";
import { fetchAgents } from "@/api/client";
import { ModeToggle } from "@/components/mode-toggle";
import { StatusDot, type StatusTone } from "@/components/status-dot";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { AgentAliasControl } from "@/features/agents/agent-alias-control";
import { AgentSelector } from "@/features/agents/agent-selector";
import { useMetricStream } from "@/features/metrics/use-metric-stream";
import { cn } from "@/lib/utils";
import { useAgentActions, useSelectedAgent } from "@/stores/agent-store";
import { useBaseUrl, useConnectionActions } from "@/stores/connection-store";
import { useStreamStatus, type StreamStatus } from "@/stores/metrics-store";
import { useSidebarCollapsed, useUiActions, useView, type View } from "@/stores/ui-store";

const VIEW_TITLE: Record<View, string> = {
  dashboard: "Live Dashboard",
  detail: "Metric Detail",
  compare: "Analyze",
};

const STREAM_LABEL: Record<StreamStatus, string> = {
  idle: "Idle",
  connecting: "Connecting",
  open: "Streaming",
  reconnecting: "Reconnecting",
};

const STREAM_TONE: Record<StreamStatus, StatusTone> = {
  idle: "idle",
  connecting: "warn",
  open: "online",
  reconnecting: "warn",
};

function Sidebar() {
  const view = useView();
  const collapsed = useSidebarCollapsed();
  const { setView, toggleSidebar } = useUiActions();
  const baseUrl = useBaseUrl();
  const { disconnect } = useConnectionActions();
  const { setAgents } = useAgentActions();
  const streamStatus = useStreamStatus();
  const [refreshing, setRefreshing] = useState(false);

  const refreshAgents = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const list = await fetchAgents(baseUrl);
      setAgents(list);
    } catch {
      // Keep current agent list if refresh fails transiently.
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <aside
      className={cn(
        "flex h-dvh shrink-0 flex-col overflow-hidden border-r border-border bg-sidebar text-sidebar-foreground transition-[width]",
        collapsed ? "w-14" : "w-60",
      )}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <ChartLineIcon weight="bold" className="size-5 text-primary" />
        {!collapsed && (
          <span className="font-heading text-sm font-semibold tracking-tight">VOLTA</span>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          className="ml-auto"
          onClick={toggleSidebar}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          <CaretLeftIcon className={cn("transition-transform", collapsed && "rotate-180")} />
        </Button>
      </div>

      <Separator />

      <nav className="flex shrink-0 flex-col gap-px p-2">
        <Button
          variant={view === "dashboard" ? "secondary" : "outline"}
          size="sm"
          className={cn("justify-start", collapsed && "justify-center px-0")}
          onClick={() => setView("dashboard")}
        >
          <SquaresFourIcon className="size-4" />
          {!collapsed && <span>Dashboard</span>}
        </Button>
        <Button
          variant={view === "compare" ? "secondary" : "outline"}
          size="sm"
          className={cn("justify-start", collapsed && "justify-center px-0")}
          onClick={() => setView("compare")}
        >
          <ArrowsLeftRightIcon className="size-4" />
          {!collapsed && <span>Analyze</span>}
        </Button>
      </nav>

      {!collapsed ? (
        <>
          <Separator />
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-2">
            <div className="flex shrink-0 items-center justify-between px-1">
              <span className="text-[10px] font-medium tracking-widest text-muted-foreground uppercase">
                Agents
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => void refreshAgents()}
                disabled={refreshing}
                aria-label="Refresh agent list"
                title="Refresh agent list"
              >
                <ArrowsClockwiseIcon className={cn("size-3", refreshing && "animate-spin")} />
              </Button>
            </div>
            <AgentSelector />
          </div>
        </>
      ) : (
        <div className="mt-auto" />
      )}

      <Separator />
      <div className={cn("flex shrink-0 flex-col gap-2 p-3", collapsed && "items-center")}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <StatusDot tone={STREAM_TONE[streamStatus]} pulse={streamStatus === "open"} />
          {!collapsed && <span>{STREAM_LABEL[streamStatus]}</span>}
        </div>
        {!collapsed && (
          <>
            <span
              className="truncate text-[10px] text-muted-foreground/70"
              title={baseUrl || "same origin"}
            >
              <PulseIcon className="mr-1 inline size-3" />
              {baseUrl || "same origin"}
            </span>
            <Button variant="outline" size="xs" onClick={disconnect}>
              Disconnect
            </Button>
          </>
        )}
      </div>
    </aside>
  );
}

interface DashboardLayoutProps {
  children: ReactNode;
}

export function DashboardLayout({ children }: DashboardLayoutProps) {
  const view = useView();
  const selectedAgent = useSelectedAgent();
  const reconnecting = useStreamStatus() === "reconnecting";

  useMetricStream();

  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 sm:gap-3 sm:px-6">
          <h1 className="shrink-0 font-heading text-sm font-medium">{VIEW_TITLE[view]}</h1>
          {selectedAgent && <AgentAliasControl agent={selectedAgent} />}
          {reconnecting && (
            <span className="flex items-center gap-1.5 text-xs text-amber-400">
              <ArrowsClockwiseIcon className="size-3.5 animate-spin" />
              Connection lost - retrying…
            </span>
          )}
          <div className="ml-auto shrink-0">
            <ModeToggle />
          </div>
        </header>
        <main className="flex flex-1 flex-col overflow-y-auto p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
