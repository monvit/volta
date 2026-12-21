package hub

import (
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	eventbus "github.com/monvit/volta/server/internal/eventBus"
	"google.golang.org/protobuf/proto"
)

const (
	wsWriteTimeout = 10 * time.Second
	wsPongTimeout  = 60 * time.Second
	wsPingInterval = 30 * time.Second
	wsMaxReadBytes = 512
)

type WSClient struct {
	conn    *websocket.Conn
	agentID string
	sub     *eventbus.Subscriber
	done    chan struct{}
}

type WSHub struct {
	bus       *eventbus.EventBus
	upgrader  websocket.Upgrader
	clients   map[*WSClient]struct{}
	closed    bool
	shutdown  chan struct{}
	closeOnce sync.Once
	mu        sync.Mutex
}

func New(bus *eventbus.EventBus, allowedOrigins []string) *WSHub {
	allowed := make(map[string]struct{}, len(allowedOrigins))
	for _, origin := range allowedOrigins {
		allowed[origin] = struct{}{}
	}

	return &WSHub{
		bus: bus,
		upgrader: websocket.Upgrader{
			ReadBufferSize:  1024,
			WriteBufferSize: 1024,
			CheckOrigin: func(r *http.Request) bool {
				origin := r.Header.Get("Origin")
				if origin == "" {
					return true
				}
				_, ok := allowed[origin]
				return ok
			},
		},
		clients:  make(map[*WSClient]struct{}),
		shutdown: make(chan struct{}),
	}
}

func (h *WSHub) Close() {
	h.closeOnce.Do(func() {
		h.mu.Lock()
		h.closed = true
		close(h.shutdown)
		h.mu.Unlock()
	})
}

func (h *WSHub) removeClient(c *WSClient) {
	h.mu.Lock()
	_, exists := h.clients[c]
	delete(h.clients, c)
	h.mu.Unlock()
	if exists {
		h.bus.Unsubscribe(c.sub)
	}
}

func (h *WSHub) readPump(c *WSClient) {
	defer close(c.done)
	c.conn.SetReadLimit(wsMaxReadBytes)
	_ = c.conn.SetReadDeadline(time.Now().Add(wsPongTimeout))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(wsPongTimeout))
	})
	for {
		if _, _, err := c.conn.ReadMessage(); err != nil {
			return
		}
	}
}

func (h *WSHub) pumpToClient(c *WSClient) {
	ticker := time.NewTicker(wsPingInterval)
	defer func() {
		ticker.Stop()
		_ = c.conn.Close()
		h.removeClient(c)
	}()

	sendClose := func(code int, reason string) {
		_ = c.conn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(code, reason),
			time.Now().Add(time.Second),
		)
	}

	for {
		select {
		case batch, ok := <-c.sub.Ch():
			if !ok {
				sendClose(websocket.CloseNormalClosure, "agent disconnected")
				return
			}
			data, err := proto.Marshal(batch)
			if err != nil {
				continue
			}
			_ = c.conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout))
			if err := c.conn.WriteMessage(websocket.BinaryMessage, data); err != nil {
				return
			}
		case <-ticker.C:
			if err := c.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(wsWriteTimeout)); err != nil {
				return
			}
		case <-c.done:
			return
		case <-h.shutdown:
			sendClose(websocket.CloseGoingAway, "server shutting down")
			return
		}
	}
}

func (h *WSHub) HandleWS(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	closed := h.closed
	h.mu.Unlock()
	if closed {
		http.Error(w, "server shutting down", http.StatusServiceUnavailable)
		return
	}

	agentID := r.URL.Query().Get("agent_id")
	conn, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	client := &WSClient{
		conn:    conn,
		agentID: agentID,
		done:    make(chan struct{}),
	}

	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		_ = conn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(websocket.CloseGoingAway, "server shutting down"),
			time.Now().Add(time.Second),
		)
		_ = conn.Close()
		return
	}
	client.sub = h.bus.Subscribe(agentID)
	h.clients[client] = struct{}{}
	h.mu.Unlock()

	go h.readPump(client)
	go h.pumpToClient(client)
}
