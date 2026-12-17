#ifndef VOLTA_AGENT_SRC_SCHEDULER_H_
#define VOLTA_AGENT_SRC_SCHEDULER_H_

#include <atomic>
#include <csignal>
#include <memory>
#include <stop_token>
#include <string>
#include <vector>

#include "buffer.h"
#include "collectors/collector.h"
#include "config/config.h"
#include "control/control_socket.h"
#include "exporter.h"
#include "logger/logger.h"
#include "metric.h"

extern volatile sig_atomic_t g_running;

namespace volta {
namespace agent {

class Scheduler {
 public:
  explicit Scheduler(const config::Config& config,
                     std::vector<collectors::Collector*>&& collectors,
                     std::shared_ptr<MetricsBuffer> buffer,
                     std::atomic<bool>& server_connected,
                     std::unique_ptr<logging::Logger> logger);

  void Run(std::stop_token stop_token = {});
  void RequestStop();

  std::atomic<bool> print_dashboard = false;

 private:
  void PrintDashboard();
  static std::string DescribeKey(const BufferKey& key);

  std::unique_ptr<logging::Logger> logger_;
  std::vector<collectors::Collector*> collectors_;
  const config::Config& config_;
  std::shared_ptr<MetricsBuffer> buffer_;
  std::atomic<bool>& server_connected_;
  Exporter exporter_;
  control::ControlSocket control_socket_;
  std::stop_source stop_source_;
};

}  // namespace agent
}  // namespace volta

#endif  // VOLTA_AGENT_SRC_SCHEDULER_H_
