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
import { ModeToggle } from "@/components/mode-toggle";
import { StatusDot, type StatusTone } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { AgentSelector } from "@/features/agents/agent-selector";
import { useMetricStream } from "@/features/metrics/use-metric-stream";
import { cn } from "@/lib/utils";
import { useSelectedAgentId } from "@/stores/agent-store";
import { useBaseUrl, useConnectionActions } from "@/stores/connection-store";
import { useStreamStatus, type StreamStatus } from "@/stores/metrics-store";
import { useSidebarCollapsed, useUiActions, useView, type View } from "@/stores/ui-store";

const MOBILE_SIDEBAR_TRIGGER_ID = "mobile-sidebar-trigger";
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
  const streamStatus = useStreamStatus();

  const navigate = (next: View) => {
    setView(next);
    onClose?.();
  };

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground transition-[width]",
        !mobile && "hidden h-dvh md:flex",
        mobile ? "h-full w-full" : collapsed ? "w-14" : "w-60",
      )}
    >
      <div className="flex h-12 items-center gap-2 px-3">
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

      <nav className="flex flex-col gap-px p-2">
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

      {!collapsed && (
        <>
          <Separator />
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
            <span className="px-1 text-[10px] font-medium tracking-widest text-muted-foreground uppercase">
              Agents
            </span>
            <AgentSelector onAgentSelect={onClose} />
          </div>
        </>
      )}

      <div className="mt-auto" />
      <Separator />
      <div className={cn("flex flex-col gap-2 p-3", collapsed && "items-center")}>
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
  const selectedAgentId = useSelectedAgentId();
  const reconnecting = useStreamStatus() === "reconnecting";
  const [mobileOpen, setMobileOpen] = useState(false);

  useMetricStream();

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

      <Drawer.Root
        open={mobileOpen}
        onOpenChange={setMobileOpen}
        swipeDirection="left"
        triggerId={MOBILE_SIDEBAR_TRIGGER_ID}
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4 md:px-6">
            <Drawer.Trigger
              id={MOBILE_SIDEBAR_TRIGGER_ID}
              className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "md:hidden")}
              aria-label="Open navigation menu"
            >
              <ListIcon className="size-5" />
            </Drawer.Trigger>
            <h1 className="min-w-0 truncate font-heading text-sm font-medium">{VIEW_TITLE[view]}</h1>
            {selectedAgentId && (
              <Badge
                variant="outline"
                className="min-w-0 shrink max-w-32 font-mono sm:max-w-none"
              >
                <span className="truncate" title={selectedAgentId}>
                  {selectedAgentId}
                </span>
              </Badge>
            )}
            {reconnecting && (
              <span className="flex min-w-0 shrink items-center gap-1.5 text-xs text-amber-400">
                <ArrowsClockwiseIcon className="size-3.5 shrink-0 animate-spin" />
                <span className="truncate">Connection lost - retrying…</span>
              </span>
            )}
            <div className="ml-auto shrink-0">
              <ModeToggle />
            </div>
          </header>
          <main className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-4 md:p-6">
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
