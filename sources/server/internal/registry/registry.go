package registry

import (
	"sync"
	"time"

	session "github.com/monvit/volta/server/internal/session"
)

type AgentInfo struct {
	ID           string
	Connected    bool
	Hostname     string
	AgentAlias   string
	UserAlias    *string
	FirstSeen    time.Time
	LastSeen     time.Time
	aliasVersion uint64
}

func (a AgentInfo) EffectiveAlias() string {
	if a.UserAlias != nil && *a.UserAlias != "" {
		return *a.UserAlias
	}
	return a.AgentAlias
}

type AgentRegistry struct {
	mu       sync.RWMutex
	sessions map[string]*session.AgentSession
	known    map[string]*AgentInfo
}

func (r *AgentRegistry) ensureMapsLocked() {
	if r.sessions == nil {
		r.sessions = make(map[string]*session.AgentSession)
	}
	if r.known == nil {
		r.known = make(map[string]*AgentInfo)
	}
}

func cloneStringPtr(p *string) *string {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneInfo(info *AgentInfo, connected bool) AgentInfo {
	return AgentInfo{
		ID:         info.ID,
		Connected:  connected,
		Hostname:   info.Hostname,
		AgentAlias: info.AgentAlias,
		UserAlias:  cloneStringPtr(info.UserAlias),
		FirstSeen:  info.FirstSeen,
		LastSeen:   info.LastSeen,
	}
}

func (r *AgentRegistry) addLocked(s *session.AgentSession, hostname, agentAlias string, seenAt time.Time) uint64 {
	now := seenAt.UTC()
	r.sessions[s.ID] = s

	if existing, ok := r.known[s.ID]; ok {
		existing.Hostname = hostname
		existing.AgentAlias = agentAlias
		existing.LastSeen = now
		return existing.aliasVersion
	}

	r.known[s.ID] = &AgentInfo{
		ID:         s.ID,
		Hostname:   hostname,
		AgentAlias: agentAlias,
		FirstSeen:  now,
		LastSeen:   now,
	}
	return 0
}

func (r *AgentRegistry) Add(s *session.AgentSession, hostname, agentAlias string, seenAt time.Time) uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ensureMapsLocked()

	return r.addLocked(s, hostname, agentAlias, seenAt)
}

// TryAdd registers s only if no active session already exists for s.ID.
func (r *AgentRegistry) TryAdd(s *session.AgentSession, hostname, agentAlias string, seenAt time.Time) (uint64, bool) {
	if s == nil {
		return 0, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ensureMapsLocked()

	if r.sessions[s.ID] != nil {
		return 0, false
	}
	return r.addLocked(s, hostname, agentAlias, seenAt), true
}

// SyncPersisted applies persisted metadata fetched during Connect only if s is
// still the active session. UserAlias is only updated if SetUserAlias has not
// modified the agent's alias since expectedAliasVersion was observed.
func (r *AgentRegistry) SyncPersisted(s *session.AgentSession, userAlias *string, firstSeen time.Time, expectedAliasVersion uint64) bool {
	if s == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	if r.sessions[s.ID] != s {
		return false
	}
	info, ok := r.known[s.ID]
	if !ok {
		return false
	}
	if !firstSeen.IsZero() {
		info.FirstSeen = firstSeen.UTC()
	}
	if info.aliasVersion != expectedAliasVersion {
		return false
	}
	info.UserAlias = cloneStringPtr(userAlias)
	return true
}

// Remove unregisters s only if s is still the active session for s.ID,
// retaining the agent in known metadata as offline with updated LastSeen.
func (r *AgentRegistry) Remove(s *session.AgentSession, seenAt time.Time) bool {
	if s == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	if r.sessions[s.ID] != s {
		return false
	}
	delete(r.sessions, s.ID)
	if info, ok := r.known[s.ID]; ok {
		info.LastSeen = seenAt.UTC()
	}
	return true
}

func (r *AgentRegistry) TouchLastSeen(id string, seenAt time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if info, ok := r.known[id]; ok {
		if utc := seenAt.UTC(); utc.After(info.LastSeen) {
			info.LastSeen = utc
		}
	}
}

func (r *AgentRegistry) Get(id string) *session.AgentSession {
	r.mu.RLock()
	defer r.mu.RUnlock()

	return r.sessions[id]
}

func (r *AgentRegistry) GetInfo(id string) (AgentInfo, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	info, ok := r.known[id]
	if !ok {
		return AgentInfo{}, false
	}
	_, connected := r.sessions[id]
	return cloneInfo(info, connected), true
}

func (r *AgentRegistry) SetUserAlias(id string, userAlias *string) (AgentInfo, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()

	info, ok := r.known[id]
	if !ok {
		return AgentInfo{}, false
	}
	info.UserAlias = cloneStringPtr(userAlias)
	info.aliasVersion++
	_, connected := r.sessions[id]
	return cloneInfo(info, connected), true
}

func (r *AgentRegistry) List() []*session.AgentSession {
	r.mu.RLock()
	defer r.mu.RUnlock()

	out := make([]*session.AgentSession, 0, len(r.sessions))
	for _, s := range r.sessions {
		out = append(out, s)
	}
	return out
}

func (r *AgentRegistry) ListInfo() []AgentInfo {
	r.mu.RLock()
	defer r.mu.RUnlock()

	out := make([]AgentInfo, 0, len(r.known))
	for id, info := range r.known {
		_, connected := r.sessions[id]
		out = append(out, cloneInfo(info, connected))
	}
	return out
}
