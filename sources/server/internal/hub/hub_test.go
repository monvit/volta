package hub

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	eventbus "github.com/monvit/volta/server/internal/eventBus"
)

func TestWSHubClosesSocketOnAgentDisconnect(t *testing.T) {
	bus := eventbus.New()
	h := New(bus, nil)
	defer h.Close()

	srv := httptest.NewServer(http.HandlerFunc(h.HandleWS))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "?agent_id=agent-1"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	defer conn.Close()

	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		h.mu.Lock()
		n := len(h.clients)
		h.mu.Unlock()
		if n == 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.mu.Lock()
	registered := len(h.clients)
	h.mu.Unlock()
	if registered != 1 {
		t.Fatalf("expected websocket client to register before CloseAgent, got %d", registered)
	}

	bus.CloseAgent("agent-1")

	_ = conn.SetReadDeadline(time.Now().Add(time.Second))
	_, _, err = conn.ReadMessage()
	if err == nil {
		t.Fatalf("expected websocket to close after CloseAgent")
	}
	if !websocket.IsCloseError(err, websocket.CloseNormalClosure) {
		t.Fatalf("expected CloseNormalClosure, got %v", err)
	}
}

func TestWSHubUnregistersOnIdleClientCloseAndShutdown(t *testing.T) {
	bus := eventbus.New()
	h := New(bus, nil)
	defer h.Close()

	srv := httptest.NewServer(http.HandlerFunc(h.HandleWS))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "?agent_id=agent-1"

	// 1. Client closing on an idle agent must unregister promptly via readPump.
	c1, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial c1: %v", err)
	}
	_ = c1.Close()

	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		h.mu.Lock()
		n := len(h.clients)
		h.mu.Unlock()
		if n == 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.mu.Lock()
	remaining := len(h.clients)
	h.mu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected 0 clients after client close, got %d", remaining)
	}

	// 2. Hub Close sends CloseGoingAway and rejects subsequent upgrades with 503.
	c2, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial c2: %v", err)
	}
	defer c2.Close()

	h.Close()
	h.Close() // idempotent

	_ = c2.SetReadDeadline(time.Now().Add(time.Second))
	_, _, err = c2.ReadMessage()
	if !websocket.IsCloseError(err, websocket.CloseGoingAway) {
		t.Fatalf("expected CloseGoingAway on shutdown, got %v", err)
	}

	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil || resp == nil || resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 after hub close, got err=%v resp=%v", err, resp)
	}
}
