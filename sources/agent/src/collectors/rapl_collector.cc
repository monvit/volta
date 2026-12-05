#include "rapl_collector.h"

#include <algorithm>
#include <chrono>
#include <fstream>
#include <limits>
#include <regex>
#include <utility>

namespace volta {
namespace agent {
namespace collectors {

namespace {

constexpr double kMicrojoulesPerJoule = 1.0e6;
constexpr auto kMinSampleInterval = std::chrono::milliseconds(1);

const std::regex kPackageNameRegex(R"(^package(-[0-9]+)?$)");
const std::regex kPackageIndexRegex(R"(^package-([0-9]+)$)");
const std::regex kCoreNameRegex(R"(^core(-[0-9]+)?$)");
const std::regex kCoreIndexRegex(R"(^core-([0-9]+)$)");

}  // namespace

RaplCollector::RaplCollector(std::filesystem::path powercap_root, ClockFn clock)
    : powercap_root_(std::move(powercap_root)), clock_(std::move(clock)) {}

bool RaplCollector::IsPackageName(const std::string& name) {
  return std::regex_match(name, kPackageNameRegex);
}

std::optional<int> RaplCollector::ParseSocketIndex(const std::string& name) {
  if (name == "package") return 0;
  std::smatch match;
  if (!std::regex_match(name, match, kPackageIndexRegex)) {
    return std::nullopt;
  }
  try {
    return std::stoi(match[1].str());
  } catch (...) {
    return std::nullopt;
  }
}

bool RaplCollector::IsCoreName(const std::string& name) {
  return std::regex_match(name, kCoreNameRegex);
}

std::optional<int> RaplCollector::ParseCoreIndex(const std::string& name) {
  if (name == "core") return 0;
  std::smatch match;
  if (!std::regex_match(name, match, kCoreIndexRegex)) return std::nullopt;
  try {
    return std::stoi(match[1].str());
  } catch (...) {
    return std::nullopt;
  }
}

uint64_t RaplCollector::DeltaEnergyUj(uint64_t now, uint64_t last,
                                      uint64_t max_range_uj) {
  if (now >= last) return now - last;
  if (max_range_uj > 0 && last <= max_range_uj) {
    return (max_range_uj - last) + now;
  }
  return (std::numeric_limits<uint64_t>::max() - last) + now + 1;
}

bool RaplCollector::ReadU64File(const std::filesystem::path& path,
                                uint64_t* out) const {
  std::ifstream in(path);
  if (!in) return false;
  uint64_t v = 0;
  in >> v;
  if (!in && !in.eof()) return false;
  *out = v;
  return true;
}

bool RaplCollector::ReadNameFile(const std::filesystem::path& path,
                                 std::string* out) const {
  std::ifstream in(path);
  if (!in) return false;
  std::string line;
  if (!std::getline(in, line)) return false;
  while (!line.empty() &&
         (line.back() == '\n' || line.back() == '\r' || line.back() == ' ')) {
    line.pop_back();
  }
  *out = line;
  return true;
}

std::vector<RaplCollector::PackageZone> RaplCollector::DiscoverPackages()
    const {
  std::vector<PackageZone> packages;
  std::error_code ec;
  if (!std::filesystem::is_directory(powercap_root_, ec)) return packages;

  for (const auto& entry :
       std::filesystem::directory_iterator(powercap_root_, ec)) {
    if (!entry.is_directory()) continue;

    const auto zone_dir = entry.path();
    const auto energy_path = zone_dir / "energy_uj";
    std::ifstream energy_in(energy_path);
    if (!energy_in) continue;

    std::string name;
    if (!ReadNameFile(zone_dir / "name", &name)) continue;
    if (!IsPackageName(name)) continue;

    PackageZone z;
    z.path = zone_dir;
    z.name = name;
    auto sock = ParseSocketIndex(name);
    z.socket_index = sock.value_or(-1);
    uint64_t max_range = 0;
    (void)ReadU64File(zone_dir / "max_energy_range_uj", &max_range);
    z.max_energy_range_uj = max_range;
    packages.push_back(std::move(z));
  }

  std::sort(packages.begin(), packages.end(),
            [](const PackageZone& a, const PackageZone& b) {
              if (a.socket_index != b.socket_index)
                return a.socket_index < b.socket_index;
              return a.name < b.name;
            });
  return packages;
}

std::vector<RaplCollector::CoreZone> RaplCollector::DiscoverCoreZones(
    const std::vector<PackageZone>& packages) const {
  std::vector<CoreZone> cores;
  for (const auto& package : packages) {
    std::error_code ec;
    for (const auto& entry :
         std::filesystem::directory_iterator(package.path, ec)) {
      if (ec) break;
      if (!entry.is_directory()) continue;

      const auto zone_path = entry.path();
      const auto energy_path = zone_path / "energy_uj";
      std::ifstream energy_in(energy_path);
      if (!energy_in) continue;

      std::string name;
      if (!ReadNameFile(zone_path / "name", &name) || !IsCoreName(name))
        continue;
      const auto core_index = ParseCoreIndex(name);
      if (!core_index) continue;

      CoreZone zone;
      zone.path = zone_path;
      zone.socket_index = package.socket_index;
      zone.core_index = *core_index;
      (void)ReadU64File(zone_path / "max_energy_range_uj",
                        &zone.max_energy_range_uj);
      cores.push_back(std::move(zone));
    }
  }

  std::sort(cores.begin(), cores.end(),
            [](const CoreZone& a, const CoreZone& b) {
              if (a.socket_index != b.socket_index)
                return a.socket_index < b.socket_index;
              return a.core_index < b.core_index;
            });
  return cores;
}

bool RaplCollector::Start(const std::vector<MetricType>& metrics) {
  requested_metrics_ = metrics;
  initialized_ = false;
  core_zones_.clear();

  const auto wants = [&](MetricType type) {
    return std::find(requested_metrics_.begin(), requested_metrics_.end(),
                     type) != requested_metrics_.end();
  };
  const bool wants_package = wants(MetricType::METRIC_TYPE_CPU_POWER_PACKAGE);
  const bool wants_cores = wants(MetricType::METRIC_TYPE_CPU_POWER_CORES);
  const auto log_initialization_failure = [&](const std::string& reason) {
    if (logger_) {
      logger_->Log(logging::LogLevel::WARNING_LEVEL,
                   "Failed to initialize RAPL collector: {}", reason);
    }
  };
  if (!wants_package && !wants_cores) {
    log_initialization_failure("no supported metrics were requested");
    return false;
  }

  auto packages = DiscoverPackages();
  if (packages.empty()) {
    log_initialization_failure("no package zones found under " +
                               powercap_root_.string());
    return false;
  }

  bool any_zone_initialized = false;
  if (wants_package) {
    auto it =
        std::find_if(packages.begin(), packages.end(),
                     [](const PackageZone& z) { return z.socket_index == 0; });
    if (it == packages.end()) it = packages.begin();

    uint64_t energy = 0;
    if (!ReadU64File(it->path / "energy_uj", &energy)) {
      log_initialization_failure("failed to read energy from " +
                                 (it->path / "energy_uj").string());
      return false;
    }
    active_ = *it;
    if (it->socket_index < 0) active_.socket_index = 0;
    last_energy_uj_ = energy;
    last_read_time_ = clock_();
    any_zone_initialized = true;
  }

  if (wants_cores) {
    core_zones_ = DiscoverCoreZones(packages);
    const auto now = clock_();
    for (auto& zone : core_zones_) {
      if (!ReadU64File(zone.path / "energy_uj", &zone.last_energy_uj)) continue;
      zone.last_read_time = now;
      zone.initialized = true;
      any_zone_initialized = true;
    }
    core_zones_.erase(
        std::remove_if(core_zones_.begin(), core_zones_.end(),
                       [](const CoreZone& zone) { return !zone.initialized; }),
        core_zones_.end());
    if (core_zones_.empty() && any_zone_initialized) {
      log_initialization_failure("no core zones could be initialized");
    }
  }

  initialized_ = any_zone_initialized;
  if (!initialized_) {
    log_initialization_failure("no RAPL zones could be initialized");
  }
  return initialized_;
}

void RaplCollector::Collect(std::vector<Metric>& metrics) {
  if (!initialized_ || requested_metrics_.empty()) return;
  const auto now = clock_();
  const auto timestamp =
      std::chrono::system_clock::now().time_since_epoch().count();

  const auto wants = [&](MetricType type) {
    return std::find(requested_metrics_.begin(), requested_metrics_.end(),
                     type) != requested_metrics_.end();
  };

  if (wants(MetricType::METRIC_TYPE_CPU_POWER_PACKAGE)) {
    uint64_t energy = 0;
    if (ReadU64File(active_.path / "energy_uj", &energy)) {
      const auto elapsed = now - last_read_time_;
      if (elapsed >= kMinSampleInterval) {
        const uint64_t delta_uj =
            DeltaEnergyUj(energy, last_energy_uj_, active_.max_energy_range_uj);
        last_energy_uj_ = energy;
        last_read_time_ = now;

        CpuID cpu_id;
        cpu_id.set_socket_index(active_.socket_index >= 0 ? active_.socket_index
                                                          : 0);
        cpu_id.set_core_index(0);
        metrics.push_back(
            {MetricType::METRIC_TYPE_CPU_POWER_PACKAGE,
             DeviceId{std::move(cpu_id)},
             (static_cast<double>(delta_uj) / kMicrojoulesPerJoule) /
                 std::chrono::duration<double>(elapsed).count(),
             timestamp});
      }
    }
  }

  if (!wants(MetricType::METRIC_TYPE_CPU_POWER_CORES)) return;
  for (auto& zone : core_zones_) {
    uint64_t energy = 0;
    if (!ReadU64File(zone.path / "energy_uj", &energy)) continue;

    const auto elapsed = now - zone.last_read_time;
    if (elapsed < kMinSampleInterval) continue;

    const uint64_t delta_uj =
        DeltaEnergyUj(energy, zone.last_energy_uj, zone.max_energy_range_uj);
    zone.last_energy_uj = energy;
    zone.last_read_time = now;

    CpuID cpu_id;
    cpu_id.set_socket_index(zone.socket_index >= 0 ? zone.socket_index : 0);
    cpu_id.set_core_index(zone.core_index);
    metrics.push_back({MetricType::METRIC_TYPE_CPU_POWER_CORES,
                       DeviceId{std::move(cpu_id)},
                       (static_cast<double>(delta_uj) / kMicrojoulesPerJoule) /
                           std::chrono::duration<double>(elapsed).count(),
                       timestamp});
  }
}

std::vector<MetricType> RaplCollector::Satisfiable() {
  return {MetricType::METRIC_TYPE_CPU_POWER_PACKAGE,
          MetricType::METRIC_TYPE_CPU_POWER_CORES};
}

}  // namespace collectors
}  // namespace agent
}  // namespace volta
