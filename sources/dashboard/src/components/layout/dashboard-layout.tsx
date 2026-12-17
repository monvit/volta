import { useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowsClockwiseIcon,
  ArrowsLeftRightIcon,
  CaretLeftIcon,
  ChartLineIcon,
  CheckIcon,
  PencilSimpleIcon,
  PulseIcon,
  SquaresFourIcon,
  XIcon,
} from "@phosphor-icons/react";
import { fetchAgents, updateAgentAlias, type Agent } from "@/api/client";
import { ModeToggle } from "@/components/mode-toggle";
import { StatusDot, type StatusTone } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { AgentSelector } from "@/features/agents/agent-selector";
import { useMetricStream } from "@/features/metrics/use-metric-stream";
import {
  MAX_ALIAS_LENGTH,
  agentDisplayName,
  agentHasFriendlyName,
  agentTooltip,
  isAgentOffline,
  validateAliasInput,
} from "@/lib/agents";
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

function AgentAliasControl({ agent }: { agent: Agent }) {
  const baseUrl = useBaseUrl();
  const { upsertAgent } = useAgentActions();
  const offline = isAgentOffline(agent);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startEdit = () => {
    setEditing(true);
    setDraft(agent.alias || "");
    setError(null);
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft("");
    setError(null);
  };

  const commitEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const checked = validateAliasInput(draft);
    if (!checked.valid) {
      setError(checked.error);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const updated = await updateAgentAlias(baseUrl, agent.id, checked.value);
      upsertAgent(updated);
      setEditing(false);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form onSubmit={(e) => void commitEdit(e)} className="flex min-w-0 items-center gap-1.5">
        <Input
          autoFocus
          value={draft}
          maxLength={MAX_ALIAS_LENGTH}
          disabled={saving}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") cancelEdit();
          }}
          placeholder={agent.hostname || "Alias (empty resets)"}
          aria-label="Edit selected agent alias"
          className="h-7 w-40 px-2 text-xs sm:w-48"
        />
        <Button
          type="submit"
          size="icon-xs"
          variant="secondary"
          disabled={saving}
          aria-label="Save alias"
        >
          <CheckIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={saving}
          onClick={cancelEdit}
          aria-label="Cancel rename"
        >
          <XIcon className="size-3.5" />
        </Button>
        {error && <span className="text-xs text-destructive">{error}</span>}
      </form>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Badge
        variant="outline"
        className={cn(
          "max-w-44 truncate sm:max-w-none",
          !agentHasFriendlyName(agent) && "font-mono",
        )}
        title={agentTooltip(agent)}
      >
        {agentDisplayName(agent)}
      </Badge>
      {offline && (
        <Badge variant="secondary" className="shrink-0 text-[10px] text-muted-foreground">
          Offline
        </Badge>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0"
        onClick={startEdit}
        aria-label="Rename selected agent"
        title="Rename agent alias"
      >
        <PencilSimpleIcon className="size-3.5" />
      </Button>
    </div>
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

  const selectedOffline = isAgentOffline(selectedAgent);
  const pageTitle = view === "dashboard" && selectedOffline ? "Agent History" : VIEW_TITLE[view];

  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 sm:gap-3 sm:px-6">
          <h1 className="shrink-0 font-heading text-sm font-medium">{pageTitle}</h1>
          {selectedAgent && <AgentAliasControl key={selectedAgent.id} agent={selectedAgent} />}
          {reconnecting && !selectedOffline && (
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
