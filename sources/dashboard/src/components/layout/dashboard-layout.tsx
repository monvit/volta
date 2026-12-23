import { Drawer } from "@base-ui/react/drawer";
import {
  ArrowsClockwiseIcon,
  ArrowsLeftRightIcon,
  CaretLeftIcon,
  ChartLineIcon,
  ListIcon,
  PulseIcon,
  SquaresFourIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode } from "react";
import { fetchAgents } from "@/api/client";
import { ModeToggle } from "@/components/mode-toggle";
import { StatusDot, type StatusTone } from "@/components/status-dot";
import { Button, buttonVariants } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { AgentAliasControl } from "@/features/agents/agent-alias-control";
import { AgentSelector } from "@/features/agents/agent-selector";
import { useMetricStream } from "@/features/metrics/use-metric-stream";
import { isAgentOffline } from "@/lib/agents";
import { cn } from "@/lib/utils";
import { useAgentActions, useSelectedAgent } from "@/stores/agent-store";
import { useBaseUrl, useConnectionActions } from "@/stores/connection-store";
import { useStreamStatus, type StreamStatus } from "@/stores/metrics-store";
import { useSidebarCollapsed, useUiActions, useView, type View } from "@/stores/ui-store";

const MD_UP_QUERY = "(min-width: 48rem)";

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

function Sidebar({ mobile = false, onClose }: { mobile?: boolean; onClose?: () => void }) {
  const view = useView();
  const sidebarCollapsed = useSidebarCollapsed();
  const collapsed = !mobile && sidebarCollapsed;
  const { setView, toggleSidebar } = useUiActions();
  const baseUrl = useBaseUrl();
  const { disconnect } = useConnectionActions();
  const { setAgents } = useAgentActions();
  const selectedAgent = useSelectedAgent();
  const streamStatus = useStreamStatus();
  const [refreshing, setRefreshing] = useState(false);

  const selectedOffline = isAgentOffline(selectedAgent);
  const statusTone: StatusTone = selectedOffline ? "offline" : STREAM_TONE[streamStatus];
  const statusLabel = selectedOffline ? "Offline" : STREAM_LABEL[streamStatus];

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

  const navigate = (next: View) => {
    setView(next);
    onClose?.();
  };

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-r border-border bg-sidebar text-sidebar-foreground transition-[width]",
        !mobile && "hidden h-dvh md:flex",
        mobile ? "h-full w-full" : collapsed ? "w-14" : "w-60",
      )}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <ChartLineIcon weight="bold" className="size-5 text-primary" />
        {!collapsed && (
          <span className="font-heading text-sm font-semibold tracking-tight">VOLTA</span>
        )}
        {mobile ? (
          <Drawer.Close
            className={cn(buttonVariants({ variant: "ghost", size: "icon-xs" }), "ml-auto")}
            aria-label="Close navigation menu"
          >
            <XIcon />
          </Drawer.Close>
        ) : (
          <Button
            variant="ghost"
            size="icon-xs"
            className="ml-auto"
            onClick={toggleSidebar}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            <CaretLeftIcon className={cn("transition-transform", collapsed && "rotate-180")} />
          </Button>
        )}
      </div>

      <Separator />

      <nav className="flex shrink-0 flex-col gap-px p-2">
        <Button
          variant={view === "dashboard" ? "secondary" : "outline"}
          size="sm"
          className={cn("justify-start", collapsed && "justify-center px-0")}
          onClick={() => navigate("dashboard")}
        >
          <SquaresFourIcon className="size-4" />
          {!collapsed && <span>Dashboard</span>}
        </Button>
        <Button
          variant={view === "compare" ? "secondary" : "outline"}
          size="sm"
          className={cn("justify-start", collapsed && "justify-center px-0")}
          onClick={() => navigate("compare")}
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
            <AgentSelector onAgentSelect={onClose} />
          </div>
        </>
      ) : (
        <div className="mt-auto" />
      )}

      <Separator />
      <div className={cn("flex shrink-0 flex-col gap-2 p-3", collapsed && "items-center")}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <StatusDot tone={statusTone} pulse={!selectedOffline && streamStatus === "open"} />
          {!collapsed && <span>{statusLabel}</span>}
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
  const [mobileOpen, setMobileOpen] = useState(false);

  useMetricStream();

  const selectedOffline = isAgentOffline(selectedAgent);
  const pageTitle = view === "dashboard" && selectedOffline ? "Agent History" : VIEW_TITLE[view];

  useEffect(() => {
    setMobileOpen(false);
  }, [view]);

  useEffect(() => {
    const media = window.matchMedia(MD_UP_QUERY);
    const closeOnDesktop = () => {
      if (media.matches) setMobileOpen(false);
    };
    media.addEventListener("change", closeOnDesktop);
    return () => media.removeEventListener("change", closeOnDesktop);
  }, []);

  const closeMobile = () => setMobileOpen(false);

  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      <Sidebar />

      <Drawer.Root open={mobileOpen} onOpenChange={setMobileOpen} swipeDirection="left">
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 sm:gap-3 sm:px-6">
            <Drawer.Trigger
              className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "md:hidden")}
              aria-label="Open navigation menu"
            >
              <ListIcon className="size-5" />
            </Drawer.Trigger>
            <h1 className="min-w-0 truncate font-heading text-sm font-medium">{pageTitle}</h1>
            {selectedAgent && (
              <div className="min-w-0 shrink overflow-hidden">
                <AgentAliasControl agent={selectedAgent} />
              </div>
            )}
            {reconnecting && !selectedOffline && (
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-amber-400 sm:min-w-0 sm:shrink">
                <ArrowsClockwiseIcon className="size-3.5 shrink-0 animate-spin" />
                <span className="hidden truncate sm:inline">Connection lost - retrying…</span>
              </span>
            )}
            <div className="ml-auto shrink-0">
              <ModeToggle />
            </div>
          </header>
          <main className="flex min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto p-4 md:p-6">
            {children}
          </main>
        </div>

        <Drawer.Portal>
          <Drawer.Backdrop
            className={cn(
              "fixed inset-0 z-50 bg-black/50 transition-opacity duration-200",
              "data-ending-style:opacity-0 data-starting-style:opacity-0",
            )}
          />
          <Drawer.Viewport className="fixed inset-0 z-50 flex justify-start">
            <Drawer.Popup
              className={cn(
                "h-dvh w-60 max-w-[85vw] outline-none transition-transform duration-200 ease-out",
                "data-ending-style:-translate-x-full data-starting-style:-translate-x-full",
              )}
            >
              <Drawer.Content className="h-full outline-none">
                <Drawer.Title className="sr-only">Navigation</Drawer.Title>
                <Sidebar mobile onClose={closeMobile} />
              </Drawer.Content>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.Root>
    </div>
  );
}
