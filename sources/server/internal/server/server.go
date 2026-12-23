package server

import (
	"context"
	"runtime/debug"
	"time"

	"github.com/google/uuid"
	"github.com/monvit/volta/server/internal/alias"
	controlmessage "github.com/monvit/volta/server/internal/controlMessage"
	dbstore "github.com/monvit/volta/server/internal/db"
	eventbus "github.com/monvit/volta/server/internal/eventBus"
	"github.com/monvit/volta/server/internal/logger"
	"github.com/monvit/volta/server/internal/registry"
	"github.com/monvit/volta/server/internal/session"
	"github.com/monvit/volta/server/pb"
	pbt "github.com/monvit/volta/server/pb/types"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

const (
	HANDSHAKE_TIMEOUT       = 5 * time.Second
	agentDBTimeout          = 3 * time.Second
	defaultLastSeenInterval = 30 * time.Second
)

type agentStore interface {
	Ingest(agentID string, batch *pbt.MetricBatch)
	UpsertAgent(ctx context.Context, id, hostname, agentAlias string, seenAt time.Time) (dbstore.AgentRecord, error)
	TouchAgentLastSeen(ctx context.Context, id string, seenAt time.Time) error
}

type GRPCServer struct {
	pb.UnimplementedVoltaCollectorServer

	registry *registry.AgentRegistry
	bus      *eventbus.EventBus
	store    agentStore
}

func New(registry *registry.AgentRegistry, bus *eventbus.EventBus, store *dbstore.Store) *grpc.Server {
	srv := &GRPCServer{
		registry: registry,
		bus:      bus,
	}
	if store != nil {
		srv.store = store
	}

	grpcSrv := grpc.NewServer(
		grpc.StreamInterceptor(recoveryInterceptor),
	)
	pb.RegisterVoltaCollectorServer(grpcSrv, srv)
	return grpcSrv
}

func recoveryInterceptor(
	srv any,
	ss grpc.ServerStream,
	info *grpc.StreamServerInfo,
	handler grpc.StreamHandler,
) error {
	defer func() {
		if r := recover(); r != nil {
			logger.Error("panic recovered in stream %s: %v\n%s",
				info.FullMethod, r, debug.Stack())
		}
	}()

	return handler(srv, ss)
}

type handshakeInfo struct {
	id         string
	hostname   string
	agentAlias string
}

/* Connect RPC */
func (s *GRPCServer) Connect(stream pb.VoltaCollector_ConnectServer) error {
	info, err := s.handshake(stream)
	if err != nil {
		logger.Error("(Connect) Failed to handshake with agent: %v", err)
		return err
	}

	logger.Debug("(Connect) Agent %v connected (hostname=%q alias=%q)", info.id, info.hostname, info.agentAlias)

	sess := session.New(info.id, stream)
	defer sess.Close()
	sess.Hostname = info.hostname
	sess.AgentAlias = info.agentAlias
	if !s.registry.TryReserve(sess) {
		return status.Errorf(codes.AlreadyExists, "agent with ID %v already exists", info.id)
	}
	defer func() {
		seenAt := time.Now().UTC()
		_, wasActive := s.registry.RemoveWithHook(sess, func() {
			if s.bus != nil {
				s.bus.CloseAgent(info.id)
			}
		})
		if !wasActive {
			return
		}
		if s.store != nil {
			ctx, cancel := context.WithTimeout(context.Background(), agentDBTimeout)
			if err := s.store.TouchAgentLastSeen(ctx, info.id, seenAt); err != nil {
				logger.Warn("(Connect) Failed to update last_seen for agent %v: %v", info.id, err)
			}
			cancel()
		}
	}()

	if s.store != nil {
		ctx, cancel := context.WithTimeout(stream.Context(), agentDBTimeout)
		_, err := s.store.UpsertAgent(ctx, info.id, info.hostname, info.agentAlias, time.Now().UTC())
		cancel()
		if err != nil {
			if stream.Context().Err() != nil {
				return status.FromContextError(stream.Context().Err()).Err()
			}
			logger.Warn("(Connect) Failed to persist agent %v metadata: %v", info.id, err)
		}
	}

	if !s.registry.Activate(sess) {
		return status.Errorf(codes.Internal, "failed to activate session for agent %v", info.id)
	}

	if s.store != nil {
		hbCtx, hbCancel := context.WithCancel(context.Background())
		hbDone := make(chan struct{})
		go func() {
			defer close(hbDone)
			ticker := time.NewTicker(defaultLastSeenInterval)
			defer ticker.Stop()
			for {
				select {
				case <-hbCtx.Done():
					return
				case t := <-ticker.C:
					ctx, cancel := context.WithTimeout(hbCtx, agentDBTimeout)
					if err := s.store.TouchAgentLastSeen(ctx, info.id, t.UTC()); err != nil && hbCtx.Err() == nil {
						logger.Warn("(Connect) Failed to refresh last_seen for agent %v: %v", info.id, err)
					}
					cancel()
				}
			}
		}()
		defer func() {
			hbCancel()
			<-hbDone
		}()
	}

	// StreamMetrics requires an active session. Send the command after the
	// handshake and activation, before Run starts the control stream writer.
	if err := stream.Send(controlmessage.New(pbt.MessageType_MESSAGE_STREAM_DATA)); err != nil {
		// An external command may already be waiting for the session writer.
		sess.Close()
		logger.Error("(Connect) Failed to start metrics streaming for agent %v: %v", info.id, err)
		return err
	}

	err = sess.Run()
	if err != nil {
		logger.Error("(Connect) Session error for agent %v: %v", info.id, err)
		return err
	}

	logger.Info("Agent %v disconnected", info.id)

	return nil
}

func getIdFromContext(ctx context.Context) (string, error) {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return "", status.Error(codes.InvalidArgument, "missing metadata")
	}

	ids := md.Get("agent-id")
	if len(ids) == 0 {
		return "", status.Error(codes.InvalidArgument, "missing agent-id in metadata")
	}

	return ids[0], nil
}

func (s *GRPCServer) handshake(stream pb.VoltaCollector_ConnectServer) (handshakeInfo, error) {
	ctx, cancel := context.WithTimeout(stream.Context(), HANDSHAKE_TIMEOUT)
	defer cancel()

	msgCh := make(chan *pbt.ControlMessage, 1)
	errCh := make(chan error, 1)

	go func() {
		msg, err := stream.Recv()
		if err != nil {
			errCh <- err
			return
		}
		msgCh <- msg
	}()

	select {
	case <-ctx.Done():
		return handshakeInfo{}, status.Error(codes.DeadlineExceeded, "handshake timeout")
	case err := <-errCh:
		return handshakeInfo{}, err
	case msg := <-msgCh:
		if msg.GetType() != pbt.MessageType_MESSAGE_ID {
			return handshakeInfo{}, status.Errorf(codes.InvalidArgument,
				"expected MESSAGE_ID, got %v", msg.GetType())
		}

		id, err := getIdFromContext(stream.Context())
		if err != nil {
			return handshakeInfo{}, err
		}

		if id != "" {
			parsed, err := uuid.Parse(id)
			if err != nil || parsed.String() != id {
				return handshakeInfo{}, status.Errorf(codes.InvalidArgument,
					"invalid agent-id %q: must be a canonical UUID", id)
			}
		} else {
			id = uuid.New().String()

			reply := controlmessage.New(pbt.MessageType_MESSAGE_ID, controlmessage.WithPayload(id))

			if err := stream.Send(reply); err != nil {
				return handshakeInfo{}, status.Errorf(codes.Internal,
					"failed to send agent ID: %v", err)
			}
		}

		var hostname, agentAlias string
		if hello := msg.GetAgentHello(); hello != nil {
			hostname = alias.SanitizeHostname(hello.GetHostname())
			normalized, err := alias.Normalize(hello.GetAlias())
			if err != nil {
				logger.Warn("(Connect) Agent %v sent invalid alias %q, ignoring", id, hello.GetAlias())
			} else {
				agentAlias = normalized
			}
		}

		return handshakeInfo{
			id:         id,
			hostname:   hostname,
			agentAlias: agentAlias,
		}, nil
	}
}

/* Connect RPC */

func (s *GRPCServer) StreamMetrics(stream pb.VoltaCollector_StreamMetricsServer) error {
	id, err := getIdFromContext(stream.Context())
	if err != nil {
		logger.Error("(StreamMetrics) Failed to get agent ID from context: %v", err)
		return err
	}

	sess := s.registry.Get(id)
	if sess == nil {
		logger.Error("(StreamMetrics) No session found for agent ID: %v", id)
		return status.Errorf(codes.NotFound, "no session found for agent ID: %v", id)
	}

	// NOTE: consider separating receiving and acknowledging metrics into separate goroutines to not block receiving
	for {
		batch, err := stream.Recv()
		if err != nil {
			logger.Error("(StreamMetrics) Failed to receive message from agent %v: %v", id, err)
			return err
		}

		// TODO: validate batch
		s.bus.Publish(id, batch)

		if s.store != nil {
			s.store.Ingest(id, batch)
		}

		ack := &pbt.BatchAck{
			BatchId:         batch.Id,
			SamplesReceived: uint64(len(batch.Values)),
		}

		if err := stream.Send(ack); err != nil {
			logger.Error("(StreamMetrics) Failed to send ack to agent %v: %v", id, err)
			return err
		}
	}
}
