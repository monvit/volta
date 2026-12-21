#include "cli/cli.h"

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <system_error>

#include "cli/dispatch.h"
#include "config/config_loader.h"
#include "config/config_resolution.h"
#include "control/control_command.h"
#include "control/control_socket.h"
#include "control/control_socket_path.h"
#include "utils/utils.h"

namespace volta {
namespace agent {
namespace cli {
namespace {

std::optional<logging::LogLevel> ParseLogLevel(std::string value) {
  std::transform(value.begin(), value.end(), value.begin(),
                 [](unsigned char c) { return std::tolower(c); });
  if (value == "trace" || value == "noisy")
    return logging::LogLevel::NOISY_LEVEL;
  if (value == "debug") return logging::LogLevel::DEBUG_LEVEL;
  if (value == "info") return logging::LogLevel::INFO_LEVEL;
  if (value == "warn" || value == "warning")
    return logging::LogLevel::WARNING_LEVEL;
  if (value == "error") return logging::LogLevel::ERROR_LEVEL;
  return std::nullopt;
}

int SendControlCommand(const control::ControlCommand& command) {
  try {
    auto path =
        control::ResolveControlSocketPath(control::ControlPathSide::kCli);
    int err = 0;
    auto reply =
        control::SendRequest(path.string(), control::Encode(command), &err);
    if (!reply) {
      std::cerr << "error: " << control::DescribeSendError(err) << "\n";
      return 1;
    }
    if (!reply->ok) {
      std::cerr << "error: " << reply->message << "\n";
      return 1;
    }
    std::cout << reply->message << "\n";
    return 0;
  } catch (const std::exception& ex) {
    std::cerr << "error: " << ex.what() << "\n";
    return 1;
  }
}

int RunExportStart(Args args) {
  control::DumpStart command;
  if (!args.empty()) command.path = std::filesystem::absolute(args[0]);
  return SendControlCommand(command);
}

int RunExportStop(Args) { return SendControlCommand(control::DumpEnd{}); }

int RunStatus(Args args) {
  bool verbose = false;
  for (const char* arg : args) {
    if (std::string_view(arg) == "--verbose" || std::string_view(arg) == "-v") {
      verbose = true;
    } else {
      std::cerr << "error: usage: volta status [--verbose|-v]\n";
      return 1;
    }
  }
  return SendControlCommand(control::Status{verbose});
}

int RunConfigInit(Args args) {
  if (args.size() > 1) {
    std::cerr << "error: usage: volta config init [PATH]\n";
    return 1;
  }
  const std::filesystem::path path =
      args.size() == 1 ? std::filesystem::path(args[0])
                       : std::filesystem::path(config::kSystemConfigPath);
  std::error_code ec;
  if (std::filesystem::exists(path, ec)) {
    std::cerr << "error: config already exists: " << path << "\n";
    return 1;
  }
  if (ec) {
    std::cerr << "error: cannot inspect " << path << ": " << ec.message()
              << "\n";
    return 1;
  }
  if (!path.parent_path().empty()) {
    std::filesystem::create_directories(path.parent_path(), ec);
    if (ec) {
      std::cerr << "error: cannot create " << path.parent_path() << ": "
                << ec.message() << "\n";
      return 1;
    }
  }
  std::ofstream out(path, std::ios::out | std::ios::trunc);
  if (!out) {
    std::cerr << "error: cannot create config: " << path << "\n";
    return 1;
  }
  out << config::ConfigLoader::SerializeConfig(
      config::ConfigLoader::LoadDefaultConfig());
  if (!out) {
    std::cerr << "error: failed writing config: " << path << "\n";
    return 1;
  }
  std::cout << "Created config: " << path << "\n";
  return 0;
}

}  // namespace

int RunVoltaCli(int argc, const char* argv[]) {
  static const std::vector<cli::Command> kTree = {
      {"export",
       {
           {"start", RunExportStart, "Start dumping to [PATH]"},
           {"stop", RunExportStop, "Stop the active dump"},
       },
       "Control data export"},
      {"config",
       {
           {"init", RunConfigInit, "Write a default config to [PATH]"},
       },
       "Manage configuration"},
      {"status", RunStatus, "Show agent status (--verbose to include config)"},
  };
  return cli::Dispatch(argc, argv, kTree);
}

void PrintAgentHelp(const char* prog) {
  std::cout << "Usage: " << prog
            << " [--config PATH] [--log-level LEVEL] [--alias NAME] [--help]\n"
            << " [--config PATH] [--log-level LEVEL] [--uuid-path PATH]"
            << " [--help]\n"
            << "\n"
            << "Volta monitoring agent (voltad).\n"
            << "Log levels: trace, debug, info, warning, error.\n"
            << "Config search order: --config >  $" << config::kConfigEnvVar
            << " > " << config::kSystemConfigPath << " > built-in defaults.\n";
}

std::optional<AgentOptions> ParseAgentOptions(int argc,
                                              const char* const* argv) {
  AgentOptions opts;
  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i];
    if (IsHelpFlag(arg)) {
      opts.show_help = true;
      continue;
    }
    if (arg == "--config") {
      if (i + 1 >= argc) return std::nullopt;
      opts.config_path = std::filesystem::path(argv[++i]);
      continue;
    }
    if (arg.starts_with("--config=")) {
      const std::string path = arg.substr(std::string("--config=").size());
      if (path.empty()) return std::nullopt;
      opts.config_path = std::filesystem::path(path);
      continue;
    }
    if (arg == "--log-level") {
      if (i + 1 >= argc) return std::nullopt;
      auto level = ParseLogLevel(argv[++i]);
      if (!level) return std::nullopt;
      opts.log_level = *level;
      continue;
    }
    if (arg.starts_with("--log-level=")) {
      auto level =
          ParseLogLevel(arg.substr(std::string("--log-level=").size()));
      if (!level) return std::nullopt;
      opts.log_level = *level;
      continue;
    }
    if (arg == "--alias" || arg.starts_with("--alias=")) {
      std::string_view raw;
      if (arg == "--alias") {
        if (i + 1 >= argc) return std::nullopt;
        raw = argv[++i];
      } else {
        raw = std::string_view(arg).substr(std::string_view("--alias=").size());
      }
      auto normalized = utils::NormalizeAlias(raw);
      if (!normalized || normalized->empty()) return std::nullopt;
      opts.alias = std::move(*normalized);
    }
    if (arg == "--uuid-path") {
      if (i + 1 >= argc) return std::nullopt;
      const std::string path = argv[++i];
      if (path.empty()) return std::nullopt;
      opts.uuid_path = std::filesystem::path(path);
      continue;
    }
    if (arg.starts_with("--uuid-path=")) {
      const std::string path = arg.substr(std::string("--uuid-path=").size());
      if (path.empty()) return std::nullopt;
      opts.uuid_path = std::filesystem::path(path);
      continue;
    }
    return std::nullopt;
  }
  return opts;
}

}  // namespace cli
}  // namespace agent
}  // namespace volta
