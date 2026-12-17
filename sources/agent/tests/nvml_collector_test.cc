#include "collectors/nvml_collector.h"

#include <cstdint>
#include <cstring>
#include <string>
#include <unordered_map>
#include <variant>
#include <vector>

#include "buffer.h"
#include "config/config.h"
#include "gtest/gtest.h"

namespace volta {
namespace agent {
namespace collectors {
namespace {

std::string FormatGpuId(const GpuID& id) {
  return std::to_string(id.pci_domain()) + ":" + std::to_string(id.pci_bus()) +
         ":" + std::to_string(id.pci_device()) + "." +
         std::to_string(id.pci_function());
}

struct FakeGpu {
  unsigned int domain = 0;
  unsigned int bus = 0;
  unsigned int device = 0;
  std::string bus_id;
  bool fail_handle = false;
  bool fail_pci = false;
  bool fail_power = false;
  unsigned int power_mw = 0;
  unsigned int temp_c = 0;
  unsigned int util_gpu = 0;
  unsigned int util_mem = 0;
  unsigned long long vram_used = 0;
};

struct FakeNvmlState {
  std::vector<FakeGpu> gpus;
  nvmlReturn_t init_result = NVML_SUCCESS;
  int init_calls = 0;
  int shutdown_calls = 0;
};

FakeNvmlState* g_fake = nullptr;

FakeGpu* LookupGpu(nvmlDevice_t handle) {
  const auto idx = reinterpret_cast<uintptr_t>(handle);
  if (idx == 0 || idx > g_fake->gpus.size()) return nullptr;
  return &g_fake->gpus[idx - 1];
}

nvmlReturn_t FakeInit() {
  ++g_fake->init_calls;
  return g_fake->init_result;
}

nvmlReturn_t FakeShutdown() {
  ++g_fake->shutdown_calls;
  return NVML_SUCCESS;
}

const char* FakeErrorString(nvmlReturn_t err) {
  switch (err) {
    case NVML_SUCCESS:
      return "Success";
    case NVML_ERROR_NOT_SUPPORTED:
      return "Not Supported";
    default:
      return "Fake NVML Error";
  }
}

nvmlReturn_t FakeDeviceGetCount(unsigned int* count) {
  *count = static_cast<unsigned int>(g_fake->gpus.size());
  return NVML_SUCCESS;
}

nvmlReturn_t FakeDeviceGetHandleByIndex(unsigned int index,
                                        nvmlDevice_t* device) {
  if (index >= g_fake->gpus.size()) return NVML_ERROR_INVALID_ARGUMENT;
  if (g_fake->gpus[index].fail_handle) return NVML_ERROR_UNKNOWN;
  *device = reinterpret_cast<nvmlDevice_t>(static_cast<uintptr_t>(index + 1));
  return NVML_SUCCESS;
}

nvmlReturn_t FakeDeviceGetPciInfo(nvmlDevice_t device, nvmlPciInfo_t* pci) {
  FakeGpu* gpu = LookupGpu(device);
  if (gpu == nullptr) return NVML_ERROR_INVALID_ARGUMENT;
  if (gpu->fail_pci) return NVML_ERROR_UNKNOWN;

  std::memset(pci, 0, sizeof(*pci));
  pci->domain = gpu->domain;
  pci->bus = gpu->bus;
  pci->device = gpu->device;
  std::strncpy(pci->busId, gpu->bus_id.c_str(), sizeof(pci->busId) - 1);
  return NVML_SUCCESS;
}

nvmlReturn_t FakeDeviceGetPowerUsage(nvmlDevice_t device,
                                     unsigned int* power_mw) {
  FakeGpu* gpu = LookupGpu(device);
  if (gpu == nullptr) return NVML_ERROR_INVALID_ARGUMENT;
  if (gpu->fail_power) return NVML_ERROR_NOT_SUPPORTED;
  *power_mw = gpu->power_mw;
  return NVML_SUCCESS;
}

nvmlReturn_t FakeDeviceGetTemperature(nvmlDevice_t device,
                                      nvmlTemperatureSensors_t /*sensor*/,
                                      unsigned int* temp_c) {
  FakeGpu* gpu = LookupGpu(device);
  if (gpu == nullptr) return NVML_ERROR_INVALID_ARGUMENT;
  *temp_c = gpu->temp_c;
  return NVML_SUCCESS;
}

nvmlReturn_t FakeDeviceGetUtilizationRates(nvmlDevice_t device,
                                           nvmlUtilization_t* util) {
  FakeGpu* gpu = LookupGpu(device);
  if (gpu == nullptr) return NVML_ERROR_INVALID_ARGUMENT;
  util->gpu = gpu->util_gpu;
  util->memory = gpu->util_mem;
  return NVML_SUCCESS;
}

nvmlReturn_t FakeDeviceGetMemoryInfo(nvmlDevice_t device, nvmlMemory_t* mem) {
  FakeGpu* gpu = LookupGpu(device);
  if (gpu == nullptr) return NVML_ERROR_INVALID_ARGUMENT;
  mem->used = gpu->vram_used;
  mem->free = 0;
  mem->total = gpu->vram_used;
  return NVML_SUCCESS;
}

platform::NvmlApi MakeFakeApi() {
  platform::NvmlApi api;
  api.Init = &FakeInit;
  api.Shutdown = &FakeShutdown;
  api.ErrorString = &FakeErrorString;
  api.DeviceGetCount = &FakeDeviceGetCount;
  api.DeviceGetHandleByIndex = &FakeDeviceGetHandleByIndex;
  api.DeviceGetPciInfo = &FakeDeviceGetPciInfo;
  api.DeviceGetPowerUsage = &FakeDeviceGetPowerUsage;
  api.DeviceGetTemperature = &FakeDeviceGetTemperature;
  api.DeviceGetUtilizationRates = &FakeDeviceGetUtilizationRates;
  api.DeviceGetMemoryInfo = &FakeDeviceGetMemoryInfo;
  return api;
}

class NvmlCollectorTest : public ::testing::Test {
 protected:
  void SetUp() override {
    state_ = FakeNvmlState{};
    g_fake = &state_;
    api_ = MakeFakeApi();
  }

  void TearDown() override { g_fake = nullptr; }

  FakeNvmlState state_;
  platform::NvmlApi api_;
};

TEST_F(NvmlCollectorTest, ZeroGpusDisablesCollectorAndShutsDownNvml) {
  NvmlCollector collector(&api_);

  EXPECT_FALSE(collector.Start({MetricType::METRIC_TYPE_GPU_POWER}));
  EXPECT_EQ(state_.init_calls, 1);
  EXPECT_EQ(state_.shutdown_calls, 1);

  std::vector<Metric> metrics;
  collector.Collect(metrics);
  EXPECT_TRUE(metrics.empty());
}

TEST_F(NvmlCollectorTest, CollectsMetricsFromAllGpusWithDistinctPciIds) {
  state_.gpus = {
      FakeGpu{
          .domain = 0,
          .bus = 0x01,
          .device = 0x00,
          .bus_id = "00000000:01:00.0",
          .power_mw = 245500,
          .temp_c = 68,
          .util_gpu = 94,
          .util_mem = 72,
          .vram_used = 16ULL * 1024 * 1024 * 1024,
      },
      FakeGpu{
          .domain = 0,
          .bus = 0x02,
          .device = 0x00,
          .bus_id = "00000000:02:00.0",
          .power_mw = 180250,
          .temp_c = 61,
          .util_gpu = 65,
          .util_mem = 48,
          .vram_used = 10ULL * 1024 * 1024 * 1024,
      },
      FakeGpu{
          .domain = 1,
          .bus = 0x81,
          .device = 0x00,
          .bus_id = "00000001:81:00.2",
          .power_mw = 310000,
          .temp_c = 75,
          .util_gpu = 99,
          .util_mem = 88,
          .vram_used = 22ULL * 1024 * 1024 * 1024,
      },
  };

  {
    NvmlCollector collector(&api_);
    ASSERT_TRUE(collector.Start(collector.Satisfiable()));

    std::vector<Metric> metrics;
    collector.Collect(metrics);
    ASSERT_EQ(metrics.size(), 15u);

    std::unordered_map<std::string, double> power_by_gpu;
    for (const auto& m : metrics) {
      ASSERT_TRUE(m.devId.has_value());
      const auto* gpu = std::get_if<GpuID>(&*m.devId);
      ASSERT_NE(gpu, nullptr);
      if (m.type == MetricType::METRIC_TYPE_GPU_POWER) {
        power_by_gpu[FormatGpuId(*gpu)] = m.value;
      }
    }

    EXPECT_DOUBLE_EQ(power_by_gpu["0:1:0.0"], 245.5);
    EXPECT_DOUBLE_EQ(power_by_gpu["0:2:0.0"], 180.25);
    EXPECT_DOUBLE_EQ(power_by_gpu["1:129:0.2"], 310.0);

    config::Config cfg;
    MetricsBuffer buffer(cfg);
    buffer.AddMetrics(metrics);
    EXPECT_EQ(buffer.GetAllKeys().size(), 15u);
    EXPECT_EQ(buffer.BufferedSampleCount(), 15u);
  }

  EXPECT_EQ(state_.init_calls, 1);
  EXPECT_EQ(state_.shutdown_calls, 1);
}

TEST_F(NvmlCollectorTest, SkipsBrokenGpuAndContinuesCollectingHealthyGpus) {
  state_.gpus = {
      FakeGpu{
          .domain = 0,
          .bus = 0x01,
          .device = 0x00,
          .bus_id = "00000000:01:00.0",
          .power_mw = 120000,
          .temp_c = 55,
      },
      FakeGpu{
          .domain = 0,
          .bus = 0x02,
          .device = 0x00,
          .bus_id = "00000000:02:00.0",
          .fail_pci = true,
      },
      FakeGpu{
          .domain = 0,
          .bus = 0x03,
          .device = 0x00,
          .bus_id = "00000000:03:00.0",
          .fail_power = true,
          .temp_c = 62,
      },
  };

  NvmlCollector collector(&api_);
  ASSERT_TRUE(collector.Start({MetricType::METRIC_TYPE_GPU_POWER,
                               MetricType::METRIC_TYPE_GPU_TEMPERATURE}));

  std::vector<Metric> metrics;
  collector.Collect(metrics);

  // GPU 0 produces power + temp; GPU 1 was skipped during Start;
  // GPU 2 fails power and still emits temp.
  ASSERT_EQ(metrics.size(), 3u);
  EXPECT_EQ(metrics[0].type, MetricType::METRIC_TYPE_GPU_POWER);
  EXPECT_EQ(FormatGpuId(std::get<GpuID>(*metrics[0].devId)), "0:1:0.0");
  EXPECT_DOUBLE_EQ(metrics[0].value, 120.0);

  EXPECT_EQ(metrics[1].type, MetricType::METRIC_TYPE_GPU_TEMPERATURE);
  EXPECT_EQ(FormatGpuId(std::get<GpuID>(*metrics[1].devId)), "0:1:0.0");
  EXPECT_DOUBLE_EQ(metrics[1].value, 55.0);

  EXPECT_EQ(metrics[2].type, MetricType::METRIC_TYPE_GPU_TEMPERATURE);
  EXPECT_EQ(FormatGpuId(std::get<GpuID>(*metrics[2].devId)), "0:3:0.0");
  EXPECT_DOUBLE_EQ(metrics[2].value, 62.0);
}

TEST_F(NvmlCollectorTest, FailsStartIfEveryDetectedGpuFailsInitialization) {
  state_.gpus = {
      FakeGpu{.fail_handle = true},
      FakeGpu{.fail_pci = true},
  };

  NvmlCollector collector(&api_);
  EXPECT_FALSE(collector.Start({MetricType::METRIC_TYPE_GPU_POWER}));
  EXPECT_EQ(state_.init_calls, 1);
  EXPECT_EQ(state_.shutdown_calls, 1);
}

}  // namespace
}  // namespace collectors
}  // namespace agent
}  // namespace volta
