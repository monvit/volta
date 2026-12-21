#include <atomic>
#include <iostream>
#include <string>

#include "cli/cli.h"
#include "client/volta_collector_client.h"
#include "collectors/collector.h"
#include "config/config.h"
#include "config/config_loader.h"
#include "config/config_resolution.h"
#include "logger/logger_builder.h"
#include "scheduler.h"

using namespace volta::agent;
using logging::LogLevel;

static void on_signal(int) { g_running = 0; }

void install_signal_handlers() {
  struct sigaction sa{};
  sa.sa_handler = on_signal;
  sigemptyset(&sa.sa_mask);
  sa.sa_flags = 0;

  sigaction(SIGINT, &sa, nullptr);
  sigaction(SIGTERM, &sa, nullptr);
}

int agent_mode(int argc, const char* const* argv) {
  config::Config default_config;
  auto logger = logging::BuildLogger(default_config);

  auto cli_options = cli::ParseAgentOptions(argc, argv);
  if (!cli_options) {
    logger->Log(LogLevel::ERROR_LEVEL, "Invalid arguments (try --help)");
    return 2;
  }
  if (cli_options->show_help) {
    cli::PrintAgentHelp(argv[0]);
    return 0;
  }

  config::ResolvedConfig resolved;
  try {
    resolved = config::ResolveConfig(cli_options->config_path);
  } catch (const config::ResolutionError& e) {
    logger->Log(LogLevel::ERROR_LEVEL, "{}", e.what());
    return 1;
  }

  install_signal_handlers();
  try {
    auto agent_config = config::ConfigLoader::LoadConfig(resolved.path);
    if (cli_options->log_level) {
      agent_config.log_level = *cli_options->log_level;
    }
    if (cli_options->alias) {
      agent_config.alias = *cli_options->alias;
    }
    if (cli_options->uuid_path) {
      agent_config.uuid_path = *cli_options->uuid_path;
    }
    logger = logging::BuildLogger(agent_config);

    if (resolved.source == config::ConfigSource::kBuiltinDefaults) {
      logger->Log(LogLevel::INFO_LEVEL, "Config source: {}",
                  config::ConfigSourceToString(resolved.source));
    } else {
      logger->Log(LogLevel::INFO_LEVEL, "Config source: {} ({})",
                  config::ConfigSourceToString(resolved.source),
                  resolved.path->string());
    }

    collectors::CollectorRegistry::Instance().SetLoggers(*logger);

    auto active_collectors = collectors::CollectorRegistry::Instance().Resolve(
        agent_config.requestedMetrics);

    std::shared_ptr<MetricsBuffer> buffer =
        std::make_shared<MetricsBuffer>(agent_config);
    std::atomic<bool> server_connected = false;
    Scheduler scheduler(agent_config, std::move(active_collectors), buffer,
                        server_connected, logger->WithName("Scheduler"));

    auto grpc_logger = logger->WithName("gRPC");
    std::jthread grpc_thread([logger = std::move(grpc_logger), &agent_config,
                              &buffer, &server_connected]() {
      if (auto channel = client::Client::CreateChannel(
              agent_config.server_address + ":" +
              std::to_string(agent_config.server_port))) {
        server_connected.store(true);
        client::Client grpc_client(channel, agent_config, buffer,
                                   logger->WithName("gRPC Client"));
        grpc_client.Connect();
        server_connected.store(false);
      } else {
        logger->Log(LogLevel::ERROR_LEVEL, "Failed to create gRPC channel");
      }
    });

    scheduler.Run();

  } catch (const std::exception& e) {
    logger->Log(LogLevel::ERROR_LEVEL, "Critical error: {}", e.what());
    return 1;
  }
  logger->Log(LogLevel::INFO_LEVEL, "Agent exited successfully");
  return 0;
}

int main(int argc, const char* argv[]) {
  std::string program_name(argv[0]);

  if (program_name.ends_with("volta"))
    return cli::RunVoltaCli(argc, argv);
  else if (program_name.ends_with("voltad"))
    return agent_mode(argc, argv);
  std::cerr << "This is a busy box style binary.\nLink it as \"volta\" or "
               "\"voltad\" to run."
            << std::endl;
  return 1;
}
