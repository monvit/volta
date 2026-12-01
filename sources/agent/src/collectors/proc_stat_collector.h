#ifndef VOLTA_AGENT_SRC_COLLECTORS_PROC_STAT_COLLECTOR_H_
#define VOLTA_AGENT_SRC_COLLECTORS_PROC_STAT_COLLECTOR_H_

#include <cstdint>
#include <filesystem>
#include <vector>

#include "collectors/collector.h"

namespace volta {
namespace agent {
namespace collectors {

class ProcStatCollector final : public RegisteredCollector<ProcStatCollector> {
 public:
  ProcStatCollector() = default;
  explicit ProcStatCollector(std::filesystem::path proc_stat_path);

  bool Start(const std::vector<MetricType>& metrics) override;
  void Collect(std::vector<Metric>& metrics) override;
  std::vector<MetricType> Satisfiable() override;
  std::string_view GetName() override { return "ProcStat Collector"; }

 private:
  bool ReadCpuStats(uint64_t& total_time, uint64_t& idle_time) const;

  std::filesystem::path proc_stat_path_ = "/proc/stat";
  std::vector<MetricType> requested_metrics_;
  bool initialized_ = false;
  uint64_t prev_total_ = 0;
  uint64_t prev_idle_ = 0;
};

}  // namespace collectors
}  // namespace agent
}  // namespace volta

#endif  // VOLTA_AGENT_SRC_COLLECTORS_PROC_STAT_COLLECTOR_H_
