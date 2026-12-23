package registry

import (
	"testing"

	"github.com/monvit/volta/server/internal/session"
)

func TestAgentRegistryReserveActivateRemove(t *testing.T) {
	var r AgentRegistry
	sess := &session.AgentSession{ID: "agent-1"}
	dup := &session.AgentSession{ID: "agent-1"}

	if !r.TryReserve(sess) {
		t.Fatalf("expected TryReserve to succeed")
	}
	if r.TryReserve(dup) {
		t.Fatalf("expected duplicate TryReserve to fail while pending")
	}
	if r.Get("agent-1") != nil || len(r.List()) != 0 {
		t.Fatalf("expected pending session to stay hidden until Activate")
	}
	if r.Activate(dup) {
		t.Fatalf("expected non-owner Activate to fail")
	}
	if !r.Activate(sess) {
		t.Fatalf("expected Activate to succeed")
	}
	if r.Get("agent-1") != sess || len(r.List()) != 1 {
		t.Fatalf("expected activated session to be visible")
	}
	if r.TryReserve(dup) {
		t.Fatalf("expected TryReserve to fail while active")
	}

	// Stale session cannot remove a newer active session.
	r.Add(dup)
	if r.Remove(sess) {
		t.Fatalf("expected stale Remove to return false")
	}
	if r.Get("agent-1") != dup {
		t.Fatalf("expected newer session to remain active")
	}
	if !r.Remove(dup) || r.Get("agent-1") != nil {
		t.Fatalf("expected active session removal to succeed")
	}

	// Remove also releases an unactivated reservation.
	if !r.TryReserve(sess) || !r.Remove(sess) || !r.TryReserve(dup) {
		t.Fatalf("expected Remove to release pending reservation")
	}
}
