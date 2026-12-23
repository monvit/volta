#include "scheduler.h"

#include <atomic>
#include <condition_variable>
#include <iomanip>
#include <iostream>
#include <mutex>
#include <sstream>
#include <utility>
#include <variant>

#include "config/config_loader.h"
#include "control/control_command.h"
#include "control/control_socket_path.h"

namespace volta {
namespace agent {

using logging::LogLevel;

Scheduler::Scheduler(const config::Config& config,
                     std::vector<collectors::Collector*>&& collectors,
                     std::shared_ptr<MetricsBuffer> buffer,
                     std::atomic<bool>& server_connected,
                     std::unique_ptr<logging::Logger> logger)
    : logger_(std::move(logger)),
      collectors_(std::move(collectors)),
      config_(config),
      buffer_(buffer),
      server_connected_(server_connected),
      exporter_(config),
      control_socket_(
          control::ResolveControlSocketPath(control::ControlPathSide::kDaemon)
              .string(),
          logger_->WithName("ControlSocket")) {}

void Scheduler::RequestStop() { stop_source_.request_stop(); }

void Scheduler::Run(std::stop_token external_stop) {
  std::stop_callback forward_stop(external_stop, [this] { RequestStop(); });
  auto stop_token = stop_source_.get_token();
  if (stop_token.stop_requested()) {
    return;
  }

  logger_->Log(LogLevel::INFO_LEVEL,
               "Starting collection loop (Interval: {} ms)",
               config_.collection_interval.count());

  control_socket_.Listen([this](std::string_view message)
                             -> control::ControlReply {
    auto command = control::Decode(message);
    if (!command) {
      logger_->Log(LogLevel::WARNING_LEVEL,
                   "control socket: unrecognized command");
      return {false, "Unrecognized command"};
    }
    if (const auto* start = std::get_if<control::DumpStart>(&*command)) {
      auto reply = FormatDumpReply(exporter_.StartDump(start->path));
      logger_->Log(reply.ok ? LogLevel::INFO_LEVEL : LogLevel::WARNING_LEVEL,
                   "{}", reply.message);
      return reply;
    }
    if (const auto* status = std::get_if<control::Status>(&*command)) {
      std::ostringstream message;
      message << "Agent: running\n";
      if (config_.alias && !config_.alias->empty()) {
        message << "Alias: " << *config_.alias << "\n";
      }
      message << "Buffered samples: " << buffer_->BufferedSampleCount() << "\n";
      if (server_connected_.load()) {
        message << "Server: connected (" << config_.server_address << ':'
                << config_.server_port << ")\n";
      } else {
        message << "Server: disconnected\n";
      }
      if (status->verbose) {
        message << "Loaded configuration:\n"
                << config::ConfigLoader::SerializeConfig(config_);
      }
      return {true, message.str()};
    }
    if (std::get_if<control::DumpEnd>(&*command)) {
      auto reply = FormatDumpReply(exporter_.EndDump());
      logger_->Log(LogLevel::INFO_LEVEL, "{}", reply.message);
      return reply;
    }
    logger_->Log(LogLevel::WARNING_LEVEL, "control socket: unhandled command");
    return {false, "Unhandled command"};
  });

  std::mutex wait_mu;
  std::condition_variable_any wait_cv;
  std::vector<Metric> metrics;
  metrics.reserve(config_.requestedMetrics.size());

  while (!stop_token.stop_requested()) {
    for (const auto& collector : collectors_) {
      metrics.clear();
      collector->Collect(metrics);
      buffer_->AddMetrics(metrics);
      exporter_.Dump(metrics);
    }

    if (print_dashboard.load()) PrintDashboard();

    std::unique_lock lock(wait_mu);
    wait_cv.wait_for(lock, stop_token, config_.collection_interval,
                     [] { return false; });
  }
  // Stop accepting control commands before closing the dump so a late
  // dump_start cannot open a file after shutdown cleanup.
  control_socket_.StopListening();
  if (auto stopped = exporter_.EndDump()) {
    logger_->Log(LogLevel::INFO_LEVEL, "Dump stopped: {}", stopped->string());
  }
}

std::string Scheduler::DescribeKey(const BufferKey& key) {
  std::ostringstream out;
  switch (key.metric_type) {
    case 100 ... 199:
      if (key.metric_type == METRIC_TYPE_CPU_UTILIZATION)
        out << "system";
      else
        out << "cpu=" << static_cast<int>(key.socket_index) << "/"
            << key.core_index;
      break;
    case 200 ... 299:
      out << "gpu=" << key.pci_domain << ':' << static_cast<int>(key.pci_bus)
          << ':' << static_cast<int>(key.pci_device) << '.'
          << static_cast<int>(key.pci_function);
      break;
    case 400 ... 499:
      out << "disk=" << key.disk_major << ':' << key.disk_minor;
      break;
    case 500 ... 599:
      out << "net_ifindex=" << key.ifindex;
      break;
    default:
      out << "system";
  }
  return out.str();
}

void Scheduler::PrintDashboard() {
  // ansi clean screen, move cursor to top-left
  std::cout << "\033[2J\033[1;1H";

  std::cout << "===============================================\n";
  std::cout << "    VOLTA AGENT - ACTIVE MONITOR    \n";
  std::cout << "===============================================\n";

  std::cout << std::left << std::setw(42) << "METRIC NAME" << std::setw(38)
            << "DEVICE"
            << "    " << std::fixed << "VALUE"
            << "\n";
  std::cout << "-----------------------------------------------\n";

  auto latest = buffer_->LatestSamples();
  for (const auto& [key, sample] : latest) {
    auto metric_name =
        MetricType_Name(static_cast<MetricType>(key.metric_type));
    const std::string prefix = "METRIC_TYPE_";
    if (metric_name.rfind(prefix, 0) == 0) {
      metric_name = metric_name.substr(prefix.size());
    }

    std::cout << std::left << std::setw(42) << metric_name << std::setw(38)
              << DescribeKey(key) << "    " << std::fixed
              << std::setprecision(2) << sample.value << " @ "
              << sample.timestamp_ns << "\n";
  }

  std::cout << "-----------------------------------------------\n";
  std::cout << "Data points collected: " << latest.size() << "\n";
  if (exporter_.IsActive()) std::cout << "Export in progress... \n";
  std::cout << "# of metrics buffered: " << buffer_->CapacityPerSeries()
            << "\n";
  std::cout << "Press Ctrl+C to exit."
            << "\n";
  std::cout.flush();
}

}  // namespace agent
}  // namespace volta
