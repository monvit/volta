#ifndef VOLTA_AGENT_SRC_COLLECTORS_NVML_COLLECTOR_H_
#define VOLTA_AGENT_SRC_COLLECTORS_NVML_COLLECTOR_H_

#include <vector>

#include "collectors/collector.h"
#include "platform/nvml_loader.h"

namespace volta {
namespace agent {
namespace collectors {

class NvmlCollector final : public RegisteredCollector<NvmlCollector> {
 public:
  NvmlCollector();
  explicit NvmlCollector(const platform::NvmlApi* injected_nvml);
  ~NvmlCollector() override;

  NvmlCollector(const NvmlCollector&) = delete;
  NvmlCollector& operator=(const NvmlCollector&) = delete;
  NvmlCollector(NvmlCollector&&) = delete;
  NvmlCollector& operator=(NvmlCollector&&) = delete;

  bool Start(const std::vector<MetricType>& metrics) override;
  void Collect(std::vector<Metric>& metrics) override;
  std::vector<MetricType> Satisfiable() override;
  std::string_view GetName() override { return "NVML Collector"; }

 private:
  struct GpuDevice {
    nvmlDevice_t handle = nullptr;
    GpuID id;
    unsigned int index = 0;
  };

  void Shutdown();

  std::vector<MetricType> requested_metrics_;
  std::vector<GpuDevice> devices_;

  const platform::NvmlApi* injected_nvml_ = nullptr;
  const platform::NvmlApi* nvml_ = nullptr;
  bool owns_nvml_ = false;
  bool initialized_ = false;
};

}  // namespace collectors
}  // namespace agent
}  // namespace volta

#endif  // VOLTA_AGENT_SRC_COLLECTORS_NVML_COLLECTOR_H_
