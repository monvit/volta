package registry

import (
	"testing"
	"time"

	"github.com/monvit/volta/server/internal/session"
)

func TestAgentRegistryLifecycleAndAliasPrecedence(t *testing.T) {
	var r AgentRegistry
	t1 := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	t3 := t1.Add(10 * time.Minute)

	sess := &session.AgentSession{ID: "agent-1"}
	r.Add(sess, "host-a", "agent-name", t1)

	if got := r.Get("agent-1"); got != sess {
		t.Fatalf("expected active session")
	}
	info, ok := r.GetInfo("agent-1")
	if !ok || !info.Connected || info.Hostname != "host-a" || info.EffectiveAlias() != "agent-name" {
		t.Fatalf("unexpected info after add: %+v ok=%v", info, ok)
	}

	// User override takes precedence.
	custom := "custom-name"
	info, ok = r.SetUserAlias("agent-1", &custom)
	if !ok || info.EffectiveAlias() != "custom-name" {
		t.Fatalf("expected user override, got %+v ok=%v", info, ok)
	}

	// Clearing user override reverts to the agent-reported alias.
	info, ok = r.SetUserAlias("agent-1", nil)
	if !ok || info.EffectiveAlias() != "agent-name" {
		t.Fatalf("expected revert to agent alias, got %+v ok=%v", info, ok)
	}

	// Disconnect removes the agent from the active registry.
	r.Remove("agent-1")
	if r.Get("agent-1") != nil {
		t.Fatalf("expected nil active session after remove")
	}
	if _, ok := r.GetInfo("agent-1"); ok {
		t.Fatalf("expected agent removed from registry after disconnect")
	}

	// Reconnecting with a new agent alias and synced persisted override preserves override precedence.
	r.Add(sess, "host-b", "new-agent-name", t3)
	r.SyncPersisted("agent-1", &custom, t1)
	info, _ = r.GetInfo("agent-1")
	if !info.Connected || info.Hostname != "host-b" || info.EffectiveAlias() != "custom-name" {
		t.Fatalf("expected user override preserved on reconnect: %+v", info)
	}
}
