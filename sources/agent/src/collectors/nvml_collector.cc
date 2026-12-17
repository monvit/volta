#include "collectors/nvml_collector.h"

#include <algorithm>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <string_view>

namespace volta {
namespace agent {
namespace collectors {
namespace {

uint32_t ParsePciFunctionFromBusId(std::string_view bus_id) {
  const auto dot = bus_id.rfind('.');
  if (dot == std::string_view::npos || dot + 1 >= bus_id.size()) {
    return 0;
  }
  uint32_t function = 0;
  const char* begin = bus_id.data() + dot + 1;
  const char* end = bus_id.data() + bus_id.size();
  const auto [ptr, ec] = std::from_chars(begin, end, function, 16);
  if (ec != std::errc{} || ptr != end) {
    return 0;
  }
  return function;
}

uint32_t ExtractPciFunction(const nvmlPciInfo_t& pci_info) {
  const auto bus_len = strnlen(pci_info.busId, sizeof(pci_info.busId));
  if (bus_len > 0) {
    return ParsePciFunctionFromBusId({pci_info.busId, bus_len});
  }
  const auto legacy_len =
      strnlen(pci_info.busIdLegacy, sizeof(pci_info.busIdLegacy));
  if (legacy_len > 0) {
    return ParsePciFunctionFromBusId({pci_info.busIdLegacy, legacy_len});
  }
  return 0;
}

}  // namespace

NvmlCollector::NvmlCollector() = default;

NvmlCollector::NvmlCollector(const platform::NvmlApi* injected_nvml)
    : injected_nvml_(injected_nvml) {}

NvmlCollector::~NvmlCollector() { Shutdown(); }

void NvmlCollector::Shutdown() {
  if (initialized_) {
    if (nvml_ != nullptr && nvml_->Shutdown != nullptr) {
      nvml_->Shutdown();
    }
    initialized_ = false;
  }
  devices_.clear();
  nvml_ = nullptr;
  if (owns_nvml_) {
    platform::UnloadNvml();
    owns_nvml_ = false;
  }
}

bool NvmlCollector::Start(const std::vector<MetricType>& metrics) {
  Shutdown();

  requested_metrics_ = metrics;
  if (requested_metrics_.empty()) return false;

  const platform::NvmlApi* nvml = injected_nvml_;
  bool owns_nvml = false;
  if (nvml == nullptr) {
    nvml = platform::TryLoadNvml();
    owns_nvml = nvml != nullptr;
  }
  if (nvml == nullptr) {
    if (logger_) {
      logger_->Log(logging::LogLevel::WARNING_LEVEL, "Failed to load NVML: {}",
                   platform::NvmlLoadError());
    }
    return false;
  }

  nvmlReturn_t result = nvml->Init();
  if (result != NVML_SUCCESS) {
    if (logger_) {
      logger_->Log(logging::LogLevel::WARNING_LEVEL,
                   "Failed to initialize NVML: {}", nvml->ErrorString(result));
    }
    if (owns_nvml) {
      platform::UnloadNvml();
    }
    return false;
  }

  auto fail_after_init = [nvml, owns_nvml]() {
    nvml->Shutdown();
    if (owns_nvml) {
      platform::UnloadNvml();
    }
    return false;
  };

  unsigned int device_count = 0;
  result = nvml->DeviceGetCount(&device_count);
  if (result != NVML_SUCCESS) {
    if (logger_) {
      logger_->Log(logging::LogLevel::WARNING_LEVEL,
                   "Failed to get NVML device count: {}",
                   nvml->ErrorString(result));
    }
    return fail_after_init();
  }
  if (device_count == 0) {
    if (logger_) {
      logger_->Log(logging::LogLevel::DEBUG_LEVEL,
                   "No NVIDIA devices found; disabling NVML collector");
    }
    return fail_after_init();
  }

  devices_.reserve(device_count);
  for (unsigned int i = 0; i < device_count; ++i) {
    nvmlDevice_t handle = nullptr;
    result = nvml->DeviceGetHandleByIndex(i, &handle);
    if (result != NVML_SUCCESS) {
      if (logger_) {
        logger_->Log(logging::LogLevel::WARNING_LEVEL,
                     "Failed to get NVML device handle for GPU {}: {}", i,
                     nvml->ErrorString(result));
      }
      continue;
    }

    nvmlPciInfo_t pci_info{};
    result = nvml->DeviceGetPciInfo(handle, &pci_info);
    if (result != NVML_SUCCESS) {
      if (logger_) {
        logger_->Log(logging::LogLevel::WARNING_LEVEL,
                     "Failed to get PCI info for GPU {}: {}", i,
                     nvml->ErrorString(result));
      }
      continue;
    }

    GpuID gpu_id;
    gpu_id.set_pci_domain(pci_info.domain);
    gpu_id.set_pci_bus(pci_info.bus);
    gpu_id.set_pci_device(pci_info.device);
    gpu_id.set_pci_function(ExtractPciFunction(pci_info));

    devices_.push_back(GpuDevice{
        .handle = handle,
        .id = std::move(gpu_id),
        .index = i,
    });
  }

  if (devices_.empty()) {
    if (logger_) {
      logger_->Log(logging::LogLevel::WARNING_LEVEL,
                   "Failed to initialize any of {} detected NVIDIA GPU(s)",
                   device_count);
    }
    return fail_after_init();
  }

  if (logger_) {
    logger_->Log(logging::LogLevel::INFO_LEVEL,
                 "Initialized NVML collector for {} NVIDIA GPU(s)",
                 devices_.size());
  }

  nvml_ = nvml;
  owns_nvml_ = owns_nvml;
  initialized_ = true;
  return true;
}

void NvmlCollector::Collect(std::vector<Metric>& metrics) {
  if (!initialized_ || requested_metrics_.empty() || devices_.empty()) return;

  const auto& nvml = *nvml_;
  const auto now = std::chrono::system_clock::now().time_since_epoch().count();

  const auto needs = [&](MetricType type) {
    return std::find(requested_metrics_.begin(), requested_metrics_.end(),
                     type) != requested_metrics_.end();
  };

  const bool want_power = needs(MetricType::METRIC_TYPE_GPU_POWER);
  const bool want_temp = needs(MetricType::METRIC_TYPE_GPU_TEMPERATURE);
  const bool want_util = needs(MetricType::METRIC_TYPE_GPU_UTILIZATION);
  const bool want_mem_util =
      needs(MetricType::METRIC_TYPE_GPU_SHARED_MEMORY_UTILIZATION);
  const bool want_vram = needs(MetricType::METRIC_TYPE_GPU_VRAM_USED);

  for (const auto& device : devices_) {
    const std::optional<DeviceId> dev_id = device.id;
    nvmlReturn_t result;

    if (want_power) {
      unsigned int power_mw = 0;
      result = nvml.DeviceGetPowerUsage(device.handle, &power_mw);
      if (result == NVML_SUCCESS) {
        metrics.push_back({MetricType::METRIC_TYPE_GPU_POWER, dev_id,
                           static_cast<double>(power_mw) / 1000.0, now});
      }
    }

    if (want_temp) {
      unsigned int temp_c = 0;
      result = nvml.DeviceGetTemperature(device.handle, NVML_TEMPERATURE_GPU,
                                         &temp_c);
      if (result == NVML_SUCCESS) {
        metrics.push_back({MetricType::METRIC_TYPE_GPU_TEMPERATURE, dev_id,
                           static_cast<double>(temp_c), now});
      }
    }

    if (want_util || want_mem_util) {
      nvmlUtilization_t utilization{};
      result = nvml.DeviceGetUtilizationRates(device.handle, &utilization);
      if (result == NVML_SUCCESS) {
        if (want_util) {
          metrics.push_back({MetricType::METRIC_TYPE_GPU_UTILIZATION, dev_id,
                             static_cast<double>(utilization.gpu), now});
        }
        if (want_mem_util) {
          metrics.push_back(
              {MetricType::METRIC_TYPE_GPU_SHARED_MEMORY_UTILIZATION, dev_id,
               static_cast<double>(utilization.memory), now});
        }
      }
    }

    if (want_vram) {
      nvmlMemory_t memory{};
      result = nvml.DeviceGetMemoryInfo(device.handle, &memory);
      if (result == NVML_SUCCESS) {
        metrics.push_back({MetricType::METRIC_TYPE_GPU_VRAM_USED, dev_id,
                           static_cast<double>(memory.used), now});
      }
    }
  }
}

std::vector<MetricType> NvmlCollector::Satisfiable() {
  return {MetricType::METRIC_TYPE_GPU_VRAM_USED,
          MetricType::METRIC_TYPE_GPU_UTILIZATION,
          MetricType::METRIC_TYPE_GPU_SHARED_MEMORY_UTILIZATION,
          MetricType::METRIC_TYPE_GPU_TEMPERATURE,
          MetricType::METRIC_TYPE_GPU_POWER};
}

}  // namespace collectors
}  // namespace agent
}  // namespace volta
