package server

import (
	"context"
	"io"
	"testing"
	"time"

	dbstore "github.com/monvit/volta/server/internal/db"
	eventbus "github.com/monvit/volta/server/internal/eventBus"
	"github.com/monvit/volta/server/internal/registry"
	"github.com/monvit/volta/server/pb"
	pbt "github.com/monvit/volta/server/pb/types"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

type fakeConnectStream struct {
	pb.VoltaCollector_ConnectServer
	ctx     context.Context
	cancel  context.CancelFunc
	recvMsg []*pbt.ControlMessage
	sentMsg []*pbt.ControlMessage
	idx     int
	onEOF   func()
	block   <-chan struct{}
}

func (f *fakeConnectStream) Context() context.Context { return f.ctx }

func (f *fakeConnectStream) Send(msg *pbt.ControlMessage) error {
	f.sentMsg = append(f.sentMsg, msg)
	return nil
}

func (f *fakeConnectStream) Recv() (*pbt.ControlMessage, error) {
	if f.idx >= len(f.recvMsg) {
		if f.block != nil {
			<-f.block
		}
		if f.onEOF != nil {
			f.onEOF()
		}
		if f.cancel != nil {
			f.cancel()
		}
		return nil, io.EOF
	}
	msg := f.recvMsg[f.idx]
	f.idx++
	return msg, nil
}

type fakeAgentStore struct {
	upserted []dbstore.AgentRecord
	touched  []string
	onUpsert func(ctx context.Context, id string)
	onTouch  func(ctx context.Context, id string)
}

func (f *fakeAgentStore) Ingest(string, *pbt.MetricBatch) {}

func (f *fakeAgentStore) UpsertAgent(ctx context.Context, id, hostname, agentAlias string, seenAt time.Time) (dbstore.AgentRecord, error) {
	if f.onUpsert != nil {
		f.onUpsert(ctx, id)
	}
	rec := dbstore.AgentRecord{ID: id, Hostname: hostname, AgentAlias: agentAlias, FirstSeen: seenAt, LastSeen: seenAt}
	f.upserted = append(f.upserted, rec)
	return rec, nil
}

func (f *fakeAgentStore) TouchAgentLastSeen(ctx context.Context, id string, _ time.Time) error {
	if f.onTouch != nil {
		f.onTouch(ctx, id)
	}
	f.touched = append(f.touched, id)
	return nil
}

func TestConnectExtractsAgentHelloAndPersistsBeforeActivate(t *testing.T) {
	const id = "11111111-1111-1111-1111-111111111111"
	reg := &registry.AgentRegistry{}
	bus := eventbus.New()
	var seenHiddenDuringUpsert, sawDeadline, seenActiveDuringRun bool
	store := &fakeAgentStore{
		onUpsert: func(ctx context.Context, agentID string) {
			seenHiddenDuringUpsert = reg.Get(agentID) == nil
			_, sawDeadline = ctx.Deadline()
		},
	}
	srv := &GRPCServer{
		registry: reg,
		bus:      bus,
		store:    store,
	}

	sub := bus.Subscribe(id)

	baseCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx := metadata.NewIncomingContext(baseCtx, metadata.Pairs("agent-id", id))
	stream := &fakeConnectStream{
		ctx:    ctx,
		cancel: cancel,
		onEOF: func() {
			seenActiveDuringRun = reg.Get(id) != nil
		},
		recvMsg: []*pbt.ControlMessage{
			{
				Type: pbt.MessageType_MESSAGE_ID,
				Request: &pbt.ControlMessage_AgentHello{
					AgentHello: &pbt.AgentHello{
						Hostname: "worker-gpu-01",
						Alias:    "  lab-1  ",
					},
				},
			},
		},
	}

	// EOF ends the session right after handshake.
	_ = srv.Connect(stream)

	if !seenHiddenDuringUpsert || !sawDeadline || !seenActiveDuringRun {
		t.Fatalf("unexpected lifecycle flags (hidden=%v deadline=%v active=%v)", seenHiddenDuringUpsert, sawDeadline, seenActiveDuringRun)
	}
	if len(store.upserted) != 1 || store.upserted[0].Hostname != "worker-gpu-01" || store.upserted[0].AgentAlias != "lab-1" {
		t.Fatalf("unexpected upserted record: %+v", store.upserted)
	}
	if len(store.touched) != 1 || store.touched[0] != id {
		t.Fatalf("expected TouchAgentLastSeen on disconnect, got %v", store.touched)
	}
	select {
	case _, ok := <-sub.Ch():
		if ok {
			t.Fatalf("expected subscriber channel to be closed on disconnect")
		}
	default:
		t.Fatalf("expected subscriber channel to be closed immediately on disconnect")
	}
	if reg.Get(id) != nil {
		t.Errorf("expected agent removed from registry after disconnect")
	}
}

func TestConnectSlowDisconnectDoesNotCloseReconnectedSubscriber(t *testing.T) {
	const id = "11111111-1111-1111-1111-111111111111"
	reg := &registry.AgentRegistry{}
	bus := eventbus.New()
	touchStarted := make(chan struct{})
	releaseTouch := make(chan struct{})
	var touchOnce bool
	store := &fakeAgentStore{
		onTouch: func(_ context.Context, _ string) {
			if touchOnce {
				return
			}
			touchOnce = true
			close(touchStarted)
			<-releaseTouch
		},
	}
	srv := &GRPCServer{registry: reg, bus: bus, store: store}

	oldSub := bus.Subscribe(id)
	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()
	stream1 := &fakeConnectStream{
		ctx:     metadata.NewIncomingContext(ctx1, metadata.Pairs("agent-id", id)),
		cancel:  cancel1,
		recvMsg: []*pbt.ControlMessage{{Type: pbt.MessageType_MESSAGE_ID}},
	}
	done1 := make(chan error, 1)
	go func() { done1 <- srv.Connect(stream1) }()

	<-touchStarted
	// Old subscriber must already be closed before slow TouchAgentLastSeen completes.
	select {
	case _, ok := <-oldSub.Ch():
		if ok {
			t.Fatalf("expected old subscriber closed")
		}
	default:
		t.Fatalf("expected old subscriber closed before TouchAgentLastSeen")
	}

	// Reconnect while the old disconnect is still blocked in TouchAgentLastSeen.
	hold2 := make(chan struct{})
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	stream2 := &fakeConnectStream{
		ctx:     metadata.NewIncomingContext(ctx2, metadata.Pairs("agent-id", id)),
		cancel:  cancel2,
		recvMsg: []*pbt.ControlMessage{{Type: pbt.MessageType_MESSAGE_ID}},
		block:   hold2,
	}
	done2 := make(chan error, 1)
	go func() { done2 <- srv.Connect(stream2) }()

	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && reg.Get(id) == nil {
		time.Sleep(5 * time.Millisecond)
	}
	if reg.Get(id) == nil {
		t.Fatalf("expected reconnected session to become active")
	}

	newSub := bus.Subscribe(id)
	close(releaseTouch)
	<-done1

	if reg.Get(id) == nil {
		t.Fatalf("slow disconnect removed the reconnected session")
	}
	select {
	case <-newSub.Ch():
		t.Fatalf("slow disconnect closed reconnected subscriber")
	default:
	}

	close(hold2)
	<-done2
}

func TestHandshakeBackwardCompatibleWithoutAgentHello(t *testing.T) {
	reg := &registry.AgentRegistry{}
	srv := &GRPCServer{registry: reg, bus: eventbus.New()}

	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("agent-id", ""))
	stream := &fakeConnectStream{
		ctx: ctx,
		recvMsg: []*pbt.ControlMessage{
			{Type: pbt.MessageType_MESSAGE_ID},
		},
	}

	info, err := srv.handshake(stream)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if info.id == "" {
		t.Fatalf("expected generated UUID")
	}
	if info.hostname != "" || info.agentAlias != "" {
		t.Errorf("expected empty hostname/alias for legacy agent, got %+v", info)
	}
	if len(stream.sentMsg) != 1 || stream.sentMsg[0].GetPayload() != info.id {
		t.Errorf("expected server to send generated ID back")
	}
}

func TestHandshakeRejectsNonCanonicalUUID(t *testing.T) {
	srv := &GRPCServer{registry: &registry.AgentRegistry{}, bus: eventbus.New()}

	for _, badID := range []string{"agent-1", "11111111-1111-1111-1111-11111111111A", "{11111111-1111-1111-1111-111111111111}"} {
		ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("agent-id", badID))
		stream := &fakeConnectStream{
			ctx:     ctx,
			recvMsg: []*pbt.ControlMessage{{Type: pbt.MessageType_MESSAGE_ID}},
		}
		_, err := srv.handshake(stream)
		if status.Code(err) != codes.InvalidArgument {
			t.Errorf("agent-id %q: got %v, want InvalidArgument", badID, status.Code(err))
		}
	}
}
