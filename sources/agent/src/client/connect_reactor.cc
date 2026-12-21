#include "connect_reactor.h"

#include "imessage_handler.h"
#include "logger/logger.h"

namespace volta {
namespace agent {
namespace client {

ConnectReactor::ConnectReactor(IMessageHandler* handler, const std::string& id,
                               const std::string& hostname,
                               const std::string& alias,
                               ::volta::VoltaCollector::Stub* stub,
                               std::unique_ptr<logging::Logger> logger)
    : handler_(handler),
      stub_(stub),
      logger_(std::move(logger)),
      id_(id),
      hostname_(hostname),
      alias_(alias) {}

ConnectReactor::~ConnectReactor() {
  if (!started_) return;
  Cancel();
  (void)Await();
}

void ConnectReactor::Start() {
  logger_->Log(
      logging::LogLevel::INFO_LEVEL,
      "Starting ConnectReactor for agent {} (hostname='{}', alias='{}')", id_,
      hostname_, alias_);

  started_ = true;
  context_.AddMetadata("agent-id", id_);
  stub_->async()->Connect(&context_, this);

  EnqueueWrite(CreateHelloMessage(hostname_, alias_));

  StartRead(&res_);
  StartCall();
}

void ConnectReactor::OnWriteDone(bool ok) {
  std::unique_lock l(mu_);
  writing_ = false;
  if (!ok) {
    write_failed_ = true;
    const bool cancelled = cancelled_;
    const bool should_cancel = !done_ && !cancelled_;
    l.unlock();
    if (should_cancel) {
      context_.TryCancel();
    }
    logger_->Log(cancelled ? logging::LogLevel::DEBUG_LEVEL
                           : logging::LogLevel::ERROR_LEVEL,
                 "ConnectReactor write {} for agent {}",
                 cancelled ? "cancelled" : "failed", id_);
    return;
  }

  writerqu_.pop();
  const size_t remaining = writerqu_.size();
  l.unlock();

  logger_->Log(logging::LogLevel::DEBUG_LEVEL,
               "Finished writing message to server, queue size: {}", remaining);
  Write();
}

void ConnectReactor::OnReadDone(bool ok) {
  bool cancelled = false;
  {
    std::lock_guard l(mu_);
    cancelled = cancelled_;
  }
  if (!ok) {
    logger_->Log(cancelled ? logging::LogLevel::DEBUG_LEVEL
                           : logging::LogLevel::ERROR_LEVEL,
                 "ConnectReactor read {} for agent {}",
                 cancelled ? "cancelled" : "failed", id_);
    return;
  }
  if (cancelled) return;

  logger_->Log(logging::LogLevel::DEBUG_LEVEL, "Message from server: {}",
               ::volta::MessageType_Name(res_.type()));
  handler_->OnMessage(res_);

  {
    std::lock_guard l(mu_);
    if (cancelled_) return;
  }
  StartRead(&res_);
}

void ConnectReactor::OnDone(const grpc::Status& status) {
  std::lock_guard l(mu_);
  status_ = status;
  done_ = true;
  cv_.notify_all();
}

void ConnectReactor::Cancel() {
  {
    std::lock_guard l(mu_);
    if (done_ || cancelled_) return;
    cancelled_ = true;
  }
  context_.TryCancel();
}

grpc::Status ConnectReactor::Await(std::stop_token stop_token) {
  std::stop_callback on_stop(stop_token, [this] { Cancel(); });
  std::unique_lock l(mu_);
  cv_.wait(l, [this] { return done_; });
  return status_;
}

void ConnectReactor::EnqueueWrite(::volta::ControlMessage msg) {
  logger_->Log(logging::LogLevel::DEBUG_LEVEL,
               "Enqueuing message to server: {}",
               ::volta::MessageType_Name(msg.type()));
  {
    std::lock_guard l(mu_);
    if (done_ || cancelled_ || write_failed_) return;
    writerqu_.push(std::move(msg));
  }
  Write();
}

void ConnectReactor::Write() {
  const ::volta::ControlMessage* msg = nullptr;
  {
    std::lock_guard l(mu_);
    if (writing_ || done_ || cancelled_ || write_failed_ || writerqu_.empty()) {
      return;
    }
    writing_ = true;
    msg = &writerqu_.front();
  }
  logger_->Log(logging::LogLevel::DEBUG_LEVEL,
               "Starting write of message to server: {}",
               ::volta::MessageType_Name(msg->type()));
  StartWrite(msg);
}

::volta::ControlMessage ConnectReactor::CreateMessage(
    ::volta::MessageType type, const std::string& payload) {
  ::volta::ControlMessage msg;
  msg.set_type(type);

  if (type == ::volta::MessageType::MESSAGE_ERROR) {
    msg.set_payload(payload);
  }

  return msg;
}

::volta::ControlMessage ConnectReactor::CreateHelloMessage(
    const std::string& hostname, const std::string& alias) {
  ::volta::ControlMessage msg;
  msg.set_type(::volta::MessageType::MESSAGE_ID);
  auto* hello = msg.mutable_agent_hello();
  hello->set_hostname(hostname);
  hello->set_alias(alias);
  return msg;
}

}  // namespace client
}  // namespace agent
}  // namespace volta
