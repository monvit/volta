package registry

import (
	"sync"
	"time"

	session "github.com/monvit/volta/server/internal/session"
)

type AgentInfo struct {
	ID         string
	Connected  bool
	Hostname   string
	AgentAlias string
	UserAlias  *string
	FirstSeen  time.Time
	LastSeen   time.Time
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

func (r *AgentRegistry) Add(s *session.AgentSession, hostname, agentAlias string, seenAt time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ensureMapsLocked()

	now := seenAt.UTC()
	r.sessions[s.ID] = s

	if existing, ok := r.known[s.ID]; ok {
		existing.Hostname = hostname
		existing.AgentAlias = agentAlias
		existing.LastSeen = now
		return
	}

	r.known[s.ID] = &AgentInfo{
		ID:         s.ID,
		Hostname:   hostname,
		AgentAlias: agentAlias,
		FirstSeen:  now,
		LastSeen:   now,
	}
}

func (r *AgentRegistry) SyncPersisted(id string, userAlias *string, firstSeen time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()

	info, ok := r.known[id]
	if !ok {
		return
	}
	info.UserAlias = cloneStringPtr(userAlias)
	if !firstSeen.IsZero() {
		info.FirstSeen = firstSeen.UTC()
	}
}

func (r *AgentRegistry) Remove(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()

	delete(r.sessions, id)
	delete(r.known, id)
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
