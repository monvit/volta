package server

import (
	"context"
	"io"
	"testing"
	"time"

	dbstore "github.com/monvit/volta/server/internal/db"
	eventbus "github.com/monvit/volta/server/internal/eventBus"
	"github.com/monvit/volta/server/internal/registry"
	pbt "github.com/monvit/volta/server/pb/types"
	"google.golang.org/grpc/metadata"
)

type fakeConnectStream struct {
	ctx     context.Context
	cancel  context.CancelFunc
	recvMsg []*pbt.ControlMessage
	sentMsg []*pbt.ControlMessage
	idx     int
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
	override *string
}

func (f *fakeAgentStore) Ingest(string, *pbt.MetricBatch) {}

func (f *fakeAgentStore) UpsertAgent(_ context.Context, id, hostname, agentAlias string, seenAt time.Time) (dbstore.AgentRecord, error) {
	rec := dbstore.AgentRecord{
		ID:         id,
		Hostname:   hostname,
		AgentAlias: agentAlias,
		UserAlias:  f.override,
		FirstSeen:  seenAt,
		LastSeen:   seenAt,
	}
	f.upserted = append(f.upserted, rec)
	return rec, nil
}

func (f *fakeAgentStore) TouchAgentLastSeen(_ context.Context, id string, _ time.Time) error {
	f.touched = append(f.touched, id)
	return nil
}

func TestConnectExtractsAgentHelloAndPersistsLifecycle(t *testing.T) {
	reg := &registry.AgentRegistry{}
	bus := eventbus.New()
	override := "server-override"
	store := &fakeAgentStore{override: &override}
	srv := &GRPCServer{
		registry: reg,
		bus:      bus,
		store:    store,
	}

	const agentID = "11111111-1111-1111-1111-111111111111"
	sub := bus.Subscribe(agentID)

	baseCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx := metadata.NewIncomingContext(baseCtx, metadata.Pairs("agent-id", agentID))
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
	if len(store.touched) != 1 || store.touched[0] != agentID {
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

	info, ok := reg.GetInfo(agentID)
	if !ok {
		t.Fatalf("expected agent retained in registry")
	}
	if info.Connected {
		t.Errorf("expected agent marked disconnected after EOF")
	}
	if info.Hostname != "worker-gpu-01" || info.AgentAlias != "lab-1" || info.EffectiveAlias() != "server-override" {
		t.Errorf("unexpected registry info: %+v", info)
	}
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
