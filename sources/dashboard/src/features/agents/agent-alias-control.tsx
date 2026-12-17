import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";
import { updateAgentAlias, type Agent } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  agentDisplayName,
  agentHasFriendlyName,
  agentTooltip,
  isAgentOffline,
} from "@/lib/agents";
import { cn } from "@/lib/utils";
import { useAgentActions } from "@/stores/agent-store";
import { useBaseUrl } from "@/stores/connection-store";

function AgentAliasEditor({ agent }: { agent: Agent }) {
  const baseUrl = useBaseUrl();
  const { upsertAgent } = useAgentActions();
  const offline = isAgentOffline(agent);
  const abortRef = useRef<AbortController | null>(null);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const startEdit = () => {
    setEditing(true);
    setDraft(agent.alias || "");
    setError(null);
  };

  const cancelEdit = () => {
    abortRef.current?.abort();
    setEditing(false);
    setDraft("");
    setError(null);
  };

  const commitEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (draft.trim() === (agent.alias ?? "")) {
      cancelEdit();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSaving(true);
    setError(null);
    try {
      const updated = await updateAgentAlias(baseUrl, agent.id, draft, controller.signal);
      upsertAgent(updated);
      setEditing(false);
      setDraft("");
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSaving(false);
      }
    }
  };

  if (editing) {
    return (
      <form
        onSubmit={(e) => void commitEdit(e)}
        onKeyDown={(e) => e.key === "Escape" && cancelEdit()}
        className="flex min-w-0 items-center gap-1.5 overflow-hidden"
      >
        <Input
          autoFocus
          value={draft}
          disabled={saving}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          placeholder={agent.hostname || "Alias (empty resets)"}
          aria-label="Edit selected agent alias"
          className="h-7 w-28 min-w-0 px-2 text-xs sm:w-48"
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
        {error && (
          <span role="alert" title={error} className="max-w-48 truncate text-xs text-destructive">
            {error}
          </span>
        )}
      </form>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
      <Badge
        variant="outline"
        className={cn(
          "min-w-0 shrink max-w-44 truncate sm:max-w-none",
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

export function AgentAliasControl({ agent }: { agent: Agent }) {
  return <AgentAliasEditor key={agent.id} agent={agent} />;
}
