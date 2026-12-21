package registry

import (
	"sync"

	"github.com/monvit/volta/server/internal/session"
)

type entry struct {
	sess   *session.AgentSession
	active bool
}

// AgentRegistry tracks currently connected agent sessions and in-flight
// Connect reservations. Persisted metadata lives in PostgreSQL.
type AgentRegistry struct {
	mu      sync.RWMutex
	entries map[string]entry
}

// TryReserve claims s.ID before Connect persists metadata, preventing
// concurrent duplicate connects from racing on the metadata store.
func (r *AgentRegistry) TryReserve(s *session.AgentSession) bool {
	if s == nil || s.ID == "" {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.entries[s.ID]; exists {
		return false
	}
	if r.entries == nil {
		r.entries = make(map[string]entry)
	}
	r.entries[s.ID] = entry{sess: s}
	return true
}

// Activate promotes a reserved session to active so it is visible to callers.
func (r *AgentRegistry) Activate(s *session.AgentSession) bool {
	if s == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if e, ok := r.entries[s.ID]; !ok || e.sess != s {
		return false
	}
	r.entries[s.ID] = entry{sess: s, active: true}
	return true
}

// Add registers s directly as active.
func (r *AgentRegistry) Add(s *session.AgentSession) {
	if s == nil || s.ID == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.entries == nil {
		r.entries = make(map[string]entry)
	}
	r.entries[s.ID] = entry{sess: s, active: true}
}

// Remove clears a pending reservation or unregisters s if it is still active.
func (r *AgentRegistry) Remove(s *session.AgentSession) bool {
	removed, _ := r.RemoveWithHook(s, nil)
	return removed
}

// RemoveWithHook removes s if it is still the registered session for s.ID,
// invoking onActiveRemove under the lock when an active session is removed.
func (r *AgentRegistry) RemoveWithHook(s *session.AgentSession, onActiveRemove func()) (removed, wasActive bool) {
	if s == nil {
		return false, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	e, ok := r.entries[s.ID]
	if !ok || e.sess != s {
		return false, false
	}
	delete(r.entries, s.ID)
	if e.active && onActiveRemove != nil {
		onActiveRemove()
	}
	return true, e.active
}

func (r *AgentRegistry) Get(id string) *session.AgentSession {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if e := r.entries[id]; e.active {
		return e.sess
	}
	return nil
}

func (r *AgentRegistry) List() []*session.AgentSession {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]*session.AgentSession, 0, len(r.entries))
	for _, e := range r.entries {
		if e.active {
			out = append(out, e.sess)
		}
	}
	return out
}
