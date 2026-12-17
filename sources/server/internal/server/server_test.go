package server

import (
	"context"
	"io"
	"sync"
	"testing"
	"time"

	dbstore "github.com/monvit/volta/server/internal/db"
	eventbus "github.com/monvit/volta/server/internal/eventBus"
	"github.com/monvit/volta/server/internal/registry"
	pbt "github.com/monvit/volta/server/pb/types"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

type fakeConnectStream struct {
	ctx       context.Context
	cancel    context.CancelFunc
	recvMsg   []*pbt.ControlMessage
	sentMsg   []*pbt.ControlMessage
	idx       int
	blockEOF  <-chan struct{}
	onRecvEOF func()
}

func (f *fakeConnectStream) SetHeader(metadata.MD) error  { return nil }
func (f *fakeConnectStream) SendHeader(metadata.MD) error { return nil }
func (f *fakeConnectStream) SetTrailer(metadata.MD)       {}
func (f *fakeConnectStream) Context() context.Context     { return f.ctx }
func (f *fakeConnectStream) SendMsg(any) error            { return nil }
func (f *fakeConnectStream) RecvMsg(any) error            { return nil }

func (f *fakeConnectStream) Send(msg *pbt.ControlMessage) error {
	f.sentMsg = append(f.sentMsg, msg)
	return nil
}

func (f *fakeConnectStream) Recv() (*pbt.ControlMessage, error) {
	if f.idx >= len(f.recvMsg) {
		if f.onRecvEOF != nil {
			f.onRecvEOF()
		}
		if f.blockEOF != nil {
			<-f.blockEOF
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
	mu          sync.Mutex
	upserted    []dbstore.AgentRecord
	override    *string
	onUpsert    func()
	blockUpsert <-chan struct{}
}

func (f *fakeAgentStore) Ingest(string, *pbt.MetricBatch) {}

func (f *fakeAgentStore) UpsertAgent(_ context.Context, id, hostname, agentAlias string, seenAt time.Time) (dbstore.AgentRecord, error) {
	if f.onUpsert != nil {
		f.onUpsert()
	}
	if f.blockUpsert != nil {
		<-f.blockUpsert
	}
	rec := dbstore.AgentRecord{
		ID:         id,
		Hostname:   hostname,
		AgentAlias: agentAlias,
		UserAlias:  f.override,
		FirstSeen:  seenAt,
		LastSeen:   seenAt,
	}
	f.mu.Lock()
	f.upserted = append(f.upserted, rec)
	f.mu.Unlock()
	return rec, nil
}

func TestConnectExtractsAgentHelloAndPersistsAlias(t *testing.T) {
	reg := &registry.AgentRegistry{}
	override := "server-override"
	store := &fakeAgentStore{override: &override}
	srv := &GRPCServer{
		registry: reg,
		bus:      eventbus.New(),
		store:    store,
	}

	baseCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx := metadata.NewIncomingContext(baseCtx, metadata.Pairs("agent-id", "11111111-1111-1111-1111-111111111111"))
	stream := &fakeConnectStream{
		ctx:    ctx,
		cancel: cancel,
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

	if len(store.upserted) != 1 {
		t.Fatalf("expected 1 upsert, got %d", len(store.upserted))
	}
	if store.upserted[0].Hostname != "worker-gpu-01" || store.upserted[0].AgentAlias != "lab-1" {
		t.Fatalf("unexpected upserted record: %+v", store.upserted[0])
	}
	if _, ok := reg.GetInfo("11111111-1111-1111-1111-111111111111"); ok {
		t.Errorf("expected agent removed from registry after disconnect")
	}
}

func TestConnectUpsertDoesNotClobberConcurrentUserAlias(t *testing.T) {
	const agentID = "11111111-1111-1111-1111-111111111111"
	reg := &registry.AgentRegistry{}
	prePatch := "pre-patch-alias"
	upsertStarted := make(chan struct{})
	releaseUpsert := make(chan struct{})
	sessionRunning := make(chan struct{})
	releaseSession := make(chan struct{})

	store := &fakeAgentStore{
		override:    &prePatch,
		onUpsert:    func() { close(upsertStarted) },
		blockUpsert: releaseUpsert,
	}
	srv := &GRPCServer{
		registry: reg,
		bus:      eventbus.New(),
		store:    store,
	}

	baseCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx := metadata.NewIncomingContext(baseCtx, metadata.Pairs("agent-id", agentID))
	var once sync.Once
	stream := &fakeConnectStream{
		ctx:       ctx,
		cancel:    cancel,
		onRecvEOF: func() { once.Do(func() { close(sessionRunning) }) },
		blockEOF:  releaseSession,
		recvMsg: []*pbt.ControlMessage{
			{
				Type: pbt.MessageType_MESSAGE_ID,
				Request: &pbt.ControlMessage_AgentHello{
					AgentHello: &pbt.AgentHello{
						Hostname: "worker-gpu-01",
						Alias:    "agent-alias",
					},
				},
			},
		},
	}

	done := make(chan error, 1)
	go func() {
		done <- srv.Connect(stream)
	}()

	<-upsertStarted

	// Simulate PATCH /api/agents/{id} updating the alias while UpsertAgent is in flight.
	patched := "patched-alias"
	if _, ok := reg.SetUserAlias(agentID, &patched); !ok {
		t.Fatalf("expected agent to be registered before UpsertAgent completes")
	}

	close(releaseUpsert)
	<-sessionRunning

	info, ok := reg.GetInfo(agentID)
	if !ok {
		t.Fatalf("expected agent to remain registered while session is active")
	}
	if info.EffectiveAlias() != "patched-alias" {
		t.Fatalf("expected concurrent PATCH alias preserved, got %q", info.EffectiveAlias())
	}

	close(releaseSession)
	<-done
}

func TestConnectDuplicateRejectedWithoutClobberingLiveSession(t *testing.T) {
	const agentID = "22222222-2222-2222-2222-222222222222"
	reg := &registry.AgentRegistry{}
	srv := &GRPCServer{
		registry: reg,
		bus:      eventbus.New(),
	}

	sessionRunning := make(chan struct{})
	releaseSession := make(chan struct{})
	var once sync.Once

	baseCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	liveStream := &fakeConnectStream{
		ctx:       metadata.NewIncomingContext(baseCtx, metadata.Pairs("agent-id", agentID)),
		cancel:    cancel,
		onRecvEOF: func() { once.Do(func() { close(sessionRunning) }) },
		blockEOF:  releaseSession,
		recvMsg: []*pbt.ControlMessage{
			{Type: pbt.MessageType_MESSAGE_ID},
		},
	}

	liveDone := make(chan error, 1)
	go func() {
		liveDone <- srv.Connect(liveStream)
	}()
	<-sessionRunning

	liveSess := reg.Get(agentID)
	if liveSess == nil {
		t.Fatalf("expected live session registered")
	}

	dupCtx, dupCancel := context.WithCancel(context.Background())
	defer dupCancel()
	dupStream := &fakeConnectStream{
		ctx:    metadata.NewIncomingContext(dupCtx, metadata.Pairs("agent-id", agentID)),
		cancel: dupCancel,
		recvMsg: []*pbt.ControlMessage{
			{Type: pbt.MessageType_MESSAGE_ID},
		},
	}

	err := srv.Connect(dupStream)
	if status.Code(err) != codes.AlreadyExists {
		t.Fatalf("expected AlreadyExists for duplicate Connect, got %v", err)
	}
	if got := reg.Get(agentID); got != liveSess {
		t.Fatalf("expected live session to remain registered after rejected duplicate")
	}

	close(releaseSession)
	<-liveDone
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
