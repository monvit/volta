#include "collectors/proc_stat_collector.h"

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <utility>

namespace volta {
namespace agent {
namespace collectors {

ProcStatCollector::ProcStatCollector(std::filesystem::path proc_stat_path)
    : proc_stat_path_(std::move(proc_stat_path)) {}

bool ProcStatCollector::Start(const std::vector<MetricType>& metrics) {
  requested_metrics_ = metrics;
  initialized_ = false;
  if (!ReadCpuStats(prev_total_, prev_idle_)) return false;
  initialized_ = true;
  return true;
}

void ProcStatCollector::Collect(std::vector<Metric>& metrics) {
  if (!initialized_ || requested_metrics_.empty()) return;

  if (std::find(requested_metrics_.begin(), requested_metrics_.end(),
                MetricType::METRIC_TYPE_CPU_UTILIZATION) ==
      requested_metrics_.end()) {
    return;
  }

  uint64_t current_total = 0;
  uint64_t current_idle = 0;
  if (!ReadCpuStats(current_total, current_idle)) return;

  if (current_total <= prev_total_ || current_idle < prev_idle_) return;

  const uint64_t diff_total = current_total - prev_total_;
  const uint64_t diff_idle = current_idle - prev_idle_;
  prev_total_ = current_total;
  prev_idle_ = current_idle;

  const uint64_t busy = diff_total >= diff_idle ? (diff_total - diff_idle) : 0;
  const double usage_percent =
      static_cast<double>(busy) / static_cast<double>(diff_total) * 100.0;

  Metric m;
  m.type = MetricType::METRIC_TYPE_CPU_UTILIZATION;
  m.devId = std::nullopt;
  m.value = usage_percent;
  m.timestamp = std::chrono::system_clock::now().time_since_epoch().count();

  metrics.push_back(m);
}

std::vector<MetricType> ProcStatCollector::Satisfiable() {
  return {MetricType::METRIC_TYPE_CPU_UTILIZATION};
}

bool ProcStatCollector::ReadCpuStats(uint64_t& total, uint64_t& idle) const {
  std::ifstream file(proc_stat_path_);
  std::string line;

  if (!std::getline(file, line)) return false;

  std::istringstream iss(line);
  std::string cpu_label;
  uint64_t user = 0;
  uint64_t nice = 0;
  uint64_t system = 0;
  uint64_t cur_idle = 0;
  uint64_t iowait = 0;
  uint64_t irq = 0;
  uint64_t softirq = 0;
  uint64_t steal = 0;

  if (!(iss >> cpu_label >> user >> nice >> system >> cur_idle >> iowait >>
        irq >> softirq >> steal)) {
    return false;
  }

  idle = cur_idle + iowait;
  total = user + nice + system + idle + irq + softirq + steal;
  return true;
}

}  // namespace collectors
}  // namespace agent
}  // namespace volta
