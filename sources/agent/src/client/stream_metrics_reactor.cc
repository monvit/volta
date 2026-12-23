#include "stream_metrics_reactor.h"

namespace volta {
namespace agent {
namespace client {

StreamMetricsReactor::StreamMetricsReactor(
    ::volta::VoltaCollector::Stub* stub, const std::string& id,
    std::shared_ptr<::volta::agent::MetricsBuffer> buffer,
    OnDoneCallback on_done, std::unique_ptr<logging::Logger> logger)
    : on_done_(std::move(on_done)),
      logger_(std::move(logger)),
      buffer_(std::move(buffer)) {
  logger_->Log(logging::LogLevel::INFO_LEVEL,
               "Starting StreamMetricsReactor for agent {}", id);
  context_.AddMetadata("agent-id", id);
  stub->async()->StreamMetrics(&context_, this);

  // Hold keeps OnDone from firing while poll_thread_ may still call StartWrite.
  AddHold();
  StartRead(&ack_msg_);
  StartCall();

  try {
    poll_thread_ = std::thread([this] { PollLoop(); });
  } catch (...) {
    RemoveHold();
    Stop();
    throw;
  }
}

StreamMetricsReactor::~StreamMetricsReactor() { Stop(); }

void StreamMetricsReactor::Cancel() {
  bool should_cancel = false;
  {
    std::lock_guard l(mu_);
    closed_ = true;
    if (!done_ && !cancelled_) {
      cancelled_ = true;
      should_cancel = true;
    }
    cv_.notify_all();
  }
  if (should_cancel) {
    context_.TryCancel();
  }
}

void StreamMetricsReactor::Stop() {
  Cancel();
  if (poll_thread_.joinable()) {
    poll_thread_.join();
  }
  std::unique_lock l(mu_);
  cv_.wait(l, [this] { return done_; });
}

bool StreamMetricsReactor::IsDone() {
  std::lock_guard l(mu_);
  return done_;
}

void StreamMetricsReactor::PollLoop() {
  struct HoldGuard {
    StreamMetricsReactor* self;
    ~HoldGuard() { self->RemoveHold(); }
  } hold_guard{this};

  while (true) {
    std::unique_lock l(mu_);
    if (closed_) break;
    if (!pending_snapshots_.empty()) {
      cv_.wait_for(l, std::chrono::seconds(2), [this] { return closed_; });
      continue;
    }
    l.unlock();

    EnqueueMetrics();
    l.lock();
    if (closed_) break;
    if (!pending_snapshots_.empty()) {
      l.unlock();
      Write();
    } else {
      cv_.wait_for(l, std::chrono::seconds(1), [this] { return closed_; });
    }
  }
}

void StreamMetricsReactor::OnReadDone(bool ok) {
  if (!ok) {
    bool cancelled = false;
    {
      std::lock_guard l(mu_);
      closed_ = true;
      cancelled = cancelled_;
      cv_.notify_all();
    }
    logger_->Log(cancelled ? logging::LogLevel::DEBUG_LEVEL
                           : logging::LogLevel::ERROR_LEVEL,
                 "StreamMetricsReactor read {}",
                 cancelled ? "cancelled" : "failed");
    return;
  }

  BatchId batch_id = ack_msg_.batch_id();
  logger_->Log(logging::LogLevel::NOISY_LEVEL, "Received ACK for batch_id {}",
               batch_id);

  bool closed = false;
  {
    std::lock_guard l(mu_);
    auto it = pending_snapshots_.find(batch_id);
    if (it != pending_snapshots_.end()) {
      auto& [key, snapshot] = it->second;
      if (auto series = buffer_->GetBuffer(key)) {
        series->AckSnapshot(snapshot);
      }
      pending_snapshots_.erase(it);
    } else {
      logger_->Log(logging::LogLevel::WARNING_LEVEL,
                   "Received ACK for unknown batch_id {}", batch_id);
    }
    closed = closed_;
  }

  if (ack_msg_.has_error()) {
    logger_->Log(logging::LogLevel::ERROR_LEVEL,
                 "Received error in batch ACK: {}", ack_msg_.error());
  }

  if (!closed) {
    StartRead(&ack_msg_);
  }
}

void StreamMetricsReactor::OnWriteDone(bool ok) {
  std::unique_lock l(mu_);
  writing_ = false;
  if (!ok) {
    closed_ = true;
    const bool cancelled = cancelled_;
    const bool should_cancel = !done_ && !cancelled_;
    cv_.notify_all();
    l.unlock();
    if (should_cancel) {
      context_.TryCancel();
    }
    logger_->Log(cancelled ? logging::LogLevel::DEBUG_LEVEL
                           : logging::LogLevel::ERROR_LEVEL,
                 "StreamMetricsReactor write {}",
                 cancelled ? "cancelled" : "failed");
    return;
  }
  writerqu_.pop();
  l.unlock();
  Write();
}

void StreamMetricsReactor::OnDone(const grpc::Status& status) {
  bool cancelled = false;
  {
    std::lock_guard l(mu_);
    cancelled = cancelled_;
  }
  if (!status.ok()) {
    const bool expected =
        cancelled && status.error_code() == grpc::StatusCode::CANCELLED;
    logger_->Log(expected ? logging::LogLevel::DEBUG_LEVEL
                          : logging::LogLevel::ERROR_LEVEL,
                 "StreamMetricsReactor finished with error: {}",
                 status.error_message());
  } else {
    logger_->Log(logging::LogLevel::DEBUG_LEVEL,
                 "StreamMetricsReactor finished successfully");
  }
  if (on_done_) {
    on_done_(status);
  }
  std::lock_guard l(mu_);
  done_ = true;
  cv_.notify_all();
}

void StreamMetricsReactor::Write() {
  const ::volta::MetricBatch* msg = nullptr;
  {
    std::lock_guard l(mu_);
    if (writing_ || closed_ || writerqu_.empty()) {
      return;
    }
    writing_ = true;
    msg = &writerqu_.front();
  }
  StartWrite(msg);
}

void StreamMetricsReactor::EnqueueMetrics() {
  auto keys = buffer_->GetAllKeys();

  for (const auto& key : keys) {
    EnqueueMetrics(key);
  }
}

void StreamMetricsReactor::EnqueueMetrics(const BufferKey& key) {
  auto series = buffer_->GetBuffer(key);
  if (!series) {
    return;
  }
  ::volta::agent::SeriesBuffer::Snapshot snapshot = series->GetSnapshot();

  if (snapshot.samples.empty()) {
    return;
  }

  ::volta::MetricBatch batch;
  for (const auto& sample : snapshot.samples) {
    batch.add_timestamps_ns(sample.timestamp_ns);
    batch.add_values(sample.value);
  }

  ::volta::BatchHeader* header = batch.mutable_header();
  header->set_metric_type(static_cast<::volta::MetricType>(key.metric_type));

  ::volta::DeviceID* device_id = header->mutable_device_id();

  if (key.metric_type >= 100 && key.metric_type < 200) {
    device_id->mutable_cpu()->set_socket_index(key.socket_index);
    device_id->mutable_cpu()->set_core_index(key.core_index);
  } else if (key.metric_type >= 200 && key.metric_type < 300) {
    device_id->mutable_gpu()->set_pci_domain(key.pci_domain);
    device_id->mutable_gpu()->set_pci_bus(key.pci_bus);
    device_id->mutable_gpu()->set_pci_device(key.pci_device);
    device_id->mutable_gpu()->set_pci_function(key.pci_function);
  } else if (key.metric_type >= 400 && key.metric_type < 500) {
    device_id->mutable_disk()->set_major(key.disk_major);
    device_id->mutable_disk()->set_minor(key.disk_minor);
  } else if (key.metric_type >= 500 && key.metric_type < 600) {
    device_id->mutable_network()->set_ifindex(key.ifindex);
  }

  batch.set_id(batch_id_counter_.fetch_add(1));

  std::lock_guard l(mu_);
  if (closed_) {
    return;
  }
  pending_snapshots_.emplace(batch.id(), std::make_pair(key, snapshot));
  writerqu_.push(std::move(batch));
}

}  // namespace client
}  // namespace agent
}  // namespace volta
