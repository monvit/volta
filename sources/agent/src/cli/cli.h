#ifndef VOLTA_AGENT_CLI_CLI_H_
#define VOLTA_AGENT_CLI_CLI_H_

#include <filesystem>
#include <optional>
#include <string>

#include "logger/logger.h"

namespace volta {
namespace agent {
namespace cli {

struct AgentOptions {
  std::optional<std::filesystem::path> config_path;
  std::optional<logging::LogLevel> log_level;
  std::optional<std::string> alias;
  std::optional<std::filesystem::path> uuid_path;
  bool show_help = false;
};

int RunVoltaCli(int argc, const char* argv[]);

std::optional<AgentOptions> ParseAgentOptions(int argc,
                                              const char* const* argv);
void PrintAgentHelp(const char* prog);

}  // namespace cli
}  // namespace agent
}  // namespace volta

#endif  // VOLTA_AGENT_CLI_CLI_H_
