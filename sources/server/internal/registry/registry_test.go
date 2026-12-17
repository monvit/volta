package registry

import (
	"testing"
	"time"

	"github.com/monvit/volta/server/internal/session"
)

func TestAgentRegistryLifecycleAndAliasPrecedence(t *testing.T) {
	var r AgentRegistry
	t1 := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(5 * time.Minute)
	t3 := t2.Add(5 * time.Minute)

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

	// Disconnect retains known agent as offline with updated last_seen.
	if !r.Remove(sess, t2) {
		t.Fatalf("expected active session removal to succeed")
	}
	if r.Get("agent-1") != nil {
		t.Fatalf("expected nil active session after remove")
	}
	info, ok = r.GetInfo("agent-1")
	if !ok || info.Connected || !info.LastSeen.Equal(t2) || info.EffectiveAlias() != "custom-name" {
		t.Fatalf("unexpected info after disconnect: %+v ok=%v", info, ok)
	}

	// Reconnecting with a new agent alias does not clobber user override.
	ver := r.Add(sess, "host-b", "new-agent-name", t3)
	if !r.SyncPersisted(sess, &custom, t1, ver) {
		t.Fatalf("expected SyncPersisted to apply when version matches")
	}
	info, _ = r.GetInfo("agent-1")
	if !info.Connected || info.Hostname != "host-b" || info.EffectiveAlias() != "custom-name" {
		t.Fatalf("expected user override preserved on reconnect: %+v", info)
	}

	// Clearing user override reverts to the latest agent-reported alias.
	info, ok = r.SetUserAlias("agent-1", nil)
	if !ok || info.EffectiveAlias() != "new-agent-name" {
		t.Fatalf("expected revert to agent alias, got %+v ok=%v", info, ok)
	}
}

func TestAgentRegistryStaleSessionCannotClobberLiveSession(t *testing.T) {
	var r AgentRegistry
	t1 := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(time.Minute)

	stale := &session.AgentSession{ID: "agent-1"}
	live := &session.AgentSession{ID: "agent-1"}

	staleVer, ok := r.TryAdd(stale, "host-old", "old", t1)
	if !ok {
		t.Fatalf("expected first TryAdd to succeed")
	}
	if _, ok := r.TryAdd(live, "host-new", "new", t2); ok {
		t.Fatalf("expected duplicate TryAdd to fail while session is active")
	}

	// Even if a newer session replaces the active entry, the stale session's Remove/SyncPersisted must be ignored.
	r.Add(live, "host-new", "new", t2)
	staleAlias := "stale-db-alias"
	if r.SyncPersisted(stale, &staleAlias, t1, staleVer) {
		t.Fatalf("expected SyncPersisted for stale session to be ignored")
	}
	if r.Remove(stale, t1) {
		t.Fatalf("expected Remove for stale session to return false")
	}
	if got := r.Get("agent-1"); got != live {
		t.Fatalf("expected live session to remain active, got %v", got)
	}
	info, ok := r.GetInfo("agent-1")
	if !ok || !info.Connected || !info.LastSeen.Equal(t2) || info.EffectiveAlias() != "new" {
		t.Fatalf("expected live session metadata intact, got %+v ok=%v", info, ok)
	}
}

func TestAgentRegistrySyncPersistedDoesNotClobberConcurrentUserAlias(t *testing.T) {
	var r AgentRegistry
	t1 := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	sess := &session.AgentSession{ID: "agent-1"}

	ver := r.Add(sess, "host-a", "from-agent", t1)

	// Simulate PATCH /api/agents/{id} finishing while UpsertAgent is still in flight.
	patched := "patched-alias"
	r.SetUserAlias("agent-1", &patched)

	staleDB := "pre-patch-alias"
	if r.SyncPersisted(sess, &staleDB, t1.Add(-time.Hour), ver) {
		t.Fatalf("expected SyncPersisted to skip stale UserAlias after concurrent SetUserAlias")
	}
	info, ok := r.GetInfo("agent-1")
	if !ok || info.EffectiveAlias() != "patched-alias" {
		t.Fatalf("expected patched alias preserved, got %+v ok=%v", info, ok)
	}
	if !info.FirstSeen.Equal(t1.Add(-time.Hour)) {
		t.Fatalf("expected FirstSeen still synced, got %v", info.FirstSeen)
	}

	// Clearing alias via PATCH must also not be clobbered by a stale non-empty DB row.
	ver2 := r.Add(sess, "host-a", "from-agent", t1)
	r.SetUserAlias("agent-1", nil)
	if r.SyncPersisted(sess, &staleDB, t1, ver2) {
		t.Fatalf("expected SyncPersisted to skip stale UserAlias after concurrent clear")
	}
	info, _ = r.GetInfo("agent-1")
	if info.EffectiveAlias() != "from-agent" {
		t.Fatalf("expected cleared user alias to fall back to agent alias, got %+v", info)
	}
}
