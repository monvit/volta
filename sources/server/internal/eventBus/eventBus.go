package eventbus

import (
	"sync"

	"github.com/monvit/volta/server/internal/logger"
	"github.com/monvit/volta/server/pb/types"
)

type EventBus struct {
	mu   sync.RWMutex
	subs map[string][]*Subscriber
}

type Subscriber struct {
	ch      chan *types.MetricBatch
	agentID string
	once    sync.Once
}

func (s *Subscriber) Ch() <-chan *types.MetricBatch {
	return s.ch
}

func (s *Subscriber) close() {
	s.once.Do(func() {
		close(s.ch)
	})
}

func (b *EventBus) Publish(agentID string, metric *types.MetricBatch) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	for _, sub := range b.subs[agentID] {
		select {
		case sub.ch <- metric:
		default:
			logger.Warn("subscriber lagging, dropping metric from agent %s", agentID)
		}
	}
}

func (b *EventBus) Subscribe(agentID string) *Subscriber {
	sub := &Subscriber{
		ch:      make(chan *types.MetricBatch, 16),
		agentID: agentID,
	}
	b.mu.Lock()
	b.subs[agentID] = append(b.subs[agentID], sub)
	b.mu.Unlock()
	return sub
}

func (b *EventBus) Unsubscribe(sub *Subscriber) {
	b.mu.Lock()
	subs := b.subs[sub.agentID]
	for i, s := range subs {
		if s == sub {
			next := append(subs[:i], subs[i+1:]...)
			if len(next) == 0 {
				delete(b.subs, sub.agentID)
			} else {
				b.subs[sub.agentID] = next
			}
			break
		}
	}
	sub.close()
	b.mu.Unlock()
}

// CloseAgent unsubscribes and closes every subscriber watching agentID.
func (b *EventBus) CloseAgent(agentID string) {
	b.mu.Lock()
	subs := b.subs[agentID]
	delete(b.subs, agentID)
	for _, sub := range subs {
		sub.close()
	}
	b.mu.Unlock()
}

func New() *EventBus {
	return &EventBus{
		subs: make(map[string][]*Subscriber),
	}
}
