package commandrouter

import (
	"errors"
	"fmt"

	controlmessage "github.com/monvit/volta/server/internal/controlMessage"
	"github.com/monvit/volta/server/internal/registry"
	"github.com/monvit/volta/server/internal/session"
	pbt "github.com/monvit/volta/server/pb/types"
)

var (
	ErrAgentNotFound     = errors.New("agent not found")
	ErrAgentDisconnected = errors.New("agent disconnected")
)

type CommandRouter struct {
	registry *registry.AgentRegistry
}

func New(registry *registry.AgentRegistry) *CommandRouter {
	return &CommandRouter{
		registry: registry,
	}
}

func (r *CommandRouter) StreamData(agentID string) error {
	sess := r.registry.Get(agentID)
	if sess == nil {
		return fmt.Errorf("StreamData: %w", ErrAgentNotFound)
	}

	if err := sess.Send(controlmessage.New(pbt.MessageType_MESSAGE_STREAM_DATA)); err != nil {
		if errors.Is(err, session.ErrDisconnected) {
			return fmt.Errorf("StreamData: %w", ErrAgentDisconnected)
		}
		return err
	}

	return nil
}

func (r *CommandRouter) SendData(agentID string) error {
	return fmt.Errorf("SendData not implemented")
}
