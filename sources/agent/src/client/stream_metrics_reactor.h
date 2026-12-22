#ifndef VOLTA_AGENT_CLIENT_STREAM_METRICS_REACTOR_H_
#define VOLTA_AGENT_CLIENT_STREAM_METRICS_REACTOR_H_

#include <atomic>
#include <condition_variable>
#include <mutex>
#include <queue>
#include <thread>
#include <unordered_map>

#include "buffer.h"
#include "logger/logger.h"
#include "volta.grpc.pb.h"

namespace volta {
namespace agent {
namespace client {

using namespace ::volta::agent;

class StreamMetricsReactor final
    : public grpc::ClientBidiReactor<::volta::MetricBatch, ::volta::BatchAck> {
 public:
  using OnDoneCallback = std::function<void(const grpc::Status&)>;

  StreamMetricsReactor(::volta::VoltaCollector::Stub* stub,
                       const std::string& id,
                       std::shared_ptr<::volta::agent::MetricsBuffer> buffer,
                       OnDoneCallback on_done,
                       std::unique_ptr<logging::Logger> logger);
  ~StreamMetricsReactor() override;

  void Cancel();
  void Stop();
  bool IsDone();

  // ClientBidiReactor
  void OnReadDone(bool ok) override;
  void OnWriteDone(bool ok) override;
  void OnDone(const grpc::Status& status) override;

 private:
  using BatchId = uint64_t;

  void PollLoop();
  void Write();
  void EnqueueMetrics();
  void EnqueueMetrics(const BufferKey& key);

  OnDoneCallback on_done_;
  std::unique_ptr<logging::Logger> logger_;
  grpc::ClientContext context_;
  std::shared_ptr<MetricsBuffer> buffer_;

  std::mutex mu_;
  std::condition_variable cv_;
  std::unordered_map<BatchId, std::pair<BufferKey, SeriesBuffer::Snapshot>>
      pending_snapshots_;
  std::queue<::volta::MetricBatch> writerqu_;
  bool writing_ = false;
  bool closed_ = false;
  bool cancelled_ = false;
  bool done_ = false;

  ::volta::BatchAck ack_msg_;
  std::atomic<BatchId> batch_id_counter_{0};
  std::thread poll_thread_;
};

}  // namespace client
}  // namespace agent
}  // namespace volta

#endif  // VOLTA_AGENT_CLIENT_STREAM_METRICS_REACTOR_H_
