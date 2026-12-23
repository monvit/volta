#include "volta_collector_client.h"

#include <grpcpp/create_channel.h>

#include <algorithm>
#include <fstream>
#include <system_error>
#include <utility>

#include "buffer.h"
#include "utils/utils.h"

namespace volta {
namespace agent {
namespace client {

Client::Client(std::shared_ptr<grpc::Channel> channel, config::Config& config,
               std::shared_ptr<::volta::agent::MetricsBuffer> buffer,
               std::unique_ptr<logging::Logger> logger)
    : config_(config),
      buffer_(std::move(buffer)),
      logger_(std::move(logger)),
      stub_(::volta::VoltaCollector::NewStub(channel)) {}

// TODO: consider making this more configurable, e.g. support TLS, custom
// options, etc.
std::shared_ptr<grpc::Channel> Client::CreateChannel(
    const std::string& address, std::stop_token stop_token,
    std::chrono::milliseconds timeout) {
  if (stop_token.stop_requested()) return nullptr;
  auto channel =
      grpc::CreateChannel(address, grpc::InsecureChannelCredentials());
  if (!channel) return nullptr;

  const auto deadline = std::chrono::steady_clock::now() + timeout;
  while (!stop_token.stop_requested()) {
    const auto now = std::chrono::steady_clock::now();
    if (now >= deadline) return nullptr;
    const auto remaining =
        std::chrono::ceil<std::chrono::milliseconds>(deadline - now);
    const auto slice = std::min(std::chrono::milliseconds(50), remaining);
    if (channel->WaitForConnected(std::chrono::system_clock::now() + slice)) {
      if (stop_token.stop_requested()) return nullptr;
      return channel;
    }
  }
  return nullptr;
}

bool Client::LoadUUID(std::string& out_uuid) {
  std::ifstream f(config_.uuid_path);
  if (!std::getline(f, out_uuid) || out_uuid.empty()) {
    logger_->Log(LogLevel::DEBUG_LEVEL, "No agent UUID found at {}",
                 config_.uuid_path.string());
    return false;
  }
  logger_->Log(LogLevel::INFO_LEVEL, "Loaded agent UUID from {}",
               config_.uuid_path.string());
  return true;
}

void Client::SaveUUID(const std::string& uuid) {
  const auto& path = config_.uuid_path;
  auto fail = [&](const std::string& msg) {
    logger_->Log(LogLevel::ERROR_LEVEL, "{}", msg);
    connect_reactor_->EnqueueWrite(connect_reactor_->CreateMessage(
        ::volta::MessageType::MESSAGE_ERROR, msg));
  };

  if (uuid.empty()) {
    fail("Empty UUID received from server");
    return;
  }
  std::error_code ec;
  const auto existing = std::filesystem::status(path, ec);
  if (existing.type() == std::filesystem::file_type::not_found) {
    ec.clear();
  } else if (ec || !std::filesystem::is_regular_file(existing)) {
    fail("UUID path already exists or is inaccessible: " + path.string());
    return;
  } else {
    std::ifstream in(path);
    std::string current;
    // An empty file is not a stored id. LoadUUID ignores it, so replace it
    // instead of leaving the agent unable to persist the server-assigned id.
    if (!in || (std::getline(in, current) && !current.empty())) {
      fail("UUID path already exists or is inaccessible: " + path.string());
      return;
    }
  }

  // Write to a temp file and rename so a partial UUID file is never left.
  auto tmp = path;
  tmp += ".tmp";
  if (path.has_parent_path()) {
    std::filesystem::create_directories(path.parent_path(), ec);
  }
  if (!ec) {
    std::ofstream f(tmp);
    if (!(f << uuid << std::flush)) {
      ec = std::make_error_code(std::errc::io_error);
    }
  }
  if (!ec) {
    std::filesystem::rename(tmp, path, ec);
  }
  if (ec) {
    std::error_code ignored;
    std::filesystem::remove(tmp, ignored);
    fail("Failed to save UUID file " + path.string() + ": " + ec.message());
    return;
  }

  id_ = uuid;
  logger_->Log(LogLevel::INFO_LEVEL, "Saved agent UUID to {}", path.string());
}

void Client::Connect(std::stop_token stop_token) {
  LoadUUID(id_);
  if (stop_token.stop_requested()) return;

  stop_token_ = stop_token;
  const std::string hostname = utils::GetHostname();
  const std::string alias = config_.alias.value_or("");

  connect_reactor_ =
      std::make_unique<ConnectReactor>(this, id_, hostname, alias, stub_.get(),
                                       logger_->WithName("ConnectReactor"));
  connect_reactor_->Start();

  grpc::Status status = connect_reactor_->Await(stop_token);

  // ConnectReactor::OnDone has completed, so no OnMessage/StreamData callbacks
  // can run concurrently with teardown.
  connect_reactor_.reset();
  stream_data_reactor_.reset();

  if (!status.ok()) {
    if (stop_token.stop_requested() &&
        status.error_code() == grpc::StatusCode::CANCELLED) {
      logger_->Log(LogLevel::INFO_LEVEL, "gRPC connection closed on shutdown");
    } else {
      logger_->Log(LogLevel::ERROR_LEVEL, "Stream closed with error: {}",
                   status.error_message());
    }
  }
}

void Client::OnMessage(const ::volta::ControlMessage& msg) {
  logger_->Log(LogLevel::DEBUG_LEVEL, "Received message from server: {}",
               msg.DebugString());

  switch (msg.type()) {
    // TODO: move pinging to grpc server itself
    case ::volta::MessageType::MESSAGE_PING: {
      // TODO: timeout if pong not sent within certain time?
      connect_reactor_->EnqueueWrite(
          connect_reactor_->CreateMessage(::volta::MessageType::MESSAGE_PONG));
      break;
    }

    case ::volta::MessageType::MESSAGE_PONG: {
      // TODO: monitor latency?
      break;
    }

    case ::volta::MessageType::MESSAGE_SEND_DATA: {
      SendData();
      break;
    }

    case ::volta::MessageType::MESSAGE_STREAM_DATA: {
      StreamData();
      break;
    }

    case ::volta::MessageType::MESSAGE_ERROR: {
      logger_->Log(LogLevel::ERROR_LEVEL, "Received error message from server");
      break;
    }

    case ::volta::MessageType::MESSAGE_OK: {
      break;
    }

    case ::volta::MessageType::MESSAGE_ID: {
      logger_->Log(LogLevel::INFO_LEVEL, "Received ID from server: {}",
                   msg.payload());
      SaveUUID(msg.payload());
      break;
    }

    default: {
      logger_->Log(LogLevel::ERROR_LEVEL,
                   "Received unknown message type from server");
      break;
    }
  }
}

void Client::SendData() {
  connect_reactor_->EnqueueWrite(
      connect_reactor_->CreateMessage(::volta::MessageType::MESSAGE_OK));
}

void Client::StreamData() {
  if (buffer_ == nullptr) {
    logger_->Log(LogLevel::ERROR_LEVEL, "Cannot stream data: buffer is null");
    connect_reactor_->EnqueueWrite(connect_reactor_->CreateMessage(
        ::volta::MessageType::MESSAGE_ERROR, "Metrics buffer is null"));
    return;
  }

  if (stop_token_.stop_requested()) {
    return;
  }
  if (stream_data_reactor_ != nullptr) {
    if (!stream_data_reactor_->IsDone()) {
      logger_->Log(LogLevel::DEBUG_LEVEL,
                   "Ignoring duplicate StreamData command for active stream");
      connect_reactor_->EnqueueWrite(
          connect_reactor_->CreateMessage(::volta::MessageType::MESSAGE_OK));
      return;
    }
    // A previously failed or completed stream can be started again.
    stream_data_reactor_.reset();
  }

  stream_data_reactor_ = std::make_unique<StreamMetricsReactor>(
      stub_.get(), id_, buffer_,
      [this](const grpc::Status& status) {
        if (!status.ok()) {
          if (stop_token_.stop_requested() &&
              status.error_code() == grpc::StatusCode::CANCELLED) {
            logger_->Log(LogLevel::INFO_LEVEL,
                         "StreamData RPC closed on shutdown");
          } else {
            logger_->Log(LogLevel::ERROR_LEVEL, "StreamData RPC failed: {}",
                         status.error_message());
          }
        } else {
          logger_->Log(LogLevel::NOISY_LEVEL,
                       "StreamData RPC completed successfully");
        }
      },
      logger_->WithName("StreamMetricsReactor"));

  connect_reactor_->EnqueueWrite(
      connect_reactor_->CreateMessage(::volta::MessageType::MESSAGE_OK));
}

}  // namespace client
}  // namespace agent
}  // namespace volta
