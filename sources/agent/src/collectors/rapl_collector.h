#ifndef VOLTA_AGENT_SRC_COLLECTORS_RAPL_COLLECTOR_H_
#define VOLTA_AGENT_SRC_COLLECTORS_RAPL_COLLECTOR_H_

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "collectors/collector.h"

namespace volta {
namespace agent {
namespace collectors {

class RaplCollector final : public RegisteredCollector<RaplCollector> {
 public:
  using ClockFn = std::function<std::chrono::steady_clock::time_point()>;

  RaplCollector() = default;
  explicit RaplCollector(std::filesystem::path powercap_root,
                         ClockFn clock = &std::chrono::steady_clock::now);

  bool Start(const std::vector<MetricType>& metrics) override;
  void Collect(std::vector<Metric>& metrics) override;
  std::vector<MetricType> Satisfiable() override;
  std::string_view GetName() override { return "RAPL Collector"; }

 private:
  struct PackageZone {
    std::filesystem::path path;
    std::string name;
    int socket_index = 0;
    uint64_t max_energy_range_uj = 0;
  };

  struct CoreZone {
    std::filesystem::path path;
    int socket_index = 0;
    int core_index = 0;
    uint64_t max_energy_range_uj = 0;
    uint64_t last_energy_uj = 0;
    std::chrono::steady_clock::time_point last_read_time{};
    bool initialized = false;
  };

  static bool IsPackageName(const std::string& name);
  static std::optional<int> ParseSocketIndex(const std::string& name);
  static bool IsCoreName(const std::string& name);
  static std::optional<int> ParseCoreIndex(const std::string& name);
  static uint64_t DeltaEnergyUj(uint64_t now, uint64_t last,
                                uint64_t max_range_uj);

  std::vector<PackageZone> DiscoverPackages() const;
  std::vector<CoreZone> DiscoverCoreZones(
      const std::vector<PackageZone>& packages) const;
  bool ReadU64File(const std::filesystem::path& path, uint64_t* out) const;
  bool ReadNameFile(const std::filesystem::path& path, std::string* out) const;

  std::filesystem::path powercap_root_ = "/sys/class/powercap";
  ClockFn clock_ = &std::chrono::steady_clock::now;
  std::vector<MetricType> requested_metrics_;
  bool initialized_ = false;
  PackageZone active_;
  std::vector<CoreZone> core_zones_;
  uint64_t last_energy_uj_ = 0;
  std::chrono::steady_clock::time_point last_read_time_{};
};

}  // namespace collectors
}  // namespace agent
}  // namespace volta
#endif
