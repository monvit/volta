#include <poll.h>
#include <signal.h>
#include <sys/eventfd.h>
#include <sys/signalfd.h>
#include <unistd.h>

#include <atomic>
#include <cerrno>
#include <iostream>
#include <memory>
#include <optional>
#include <stop_token>
#include <string>
#include <thread>

#include "cli/cli.h"
#include "client/volta_collector_client.h"
#include "collectors/collector.h"
#include "config/config.h"
#include "config/config_loader.h"
#include "config/config_resolution.h"
#include "control/unique_fd.h"
#include "logger/logger_builder.h"
#include "scheduler.h"

using namespace volta::agent;
using logging::LogLevel;

namespace {

std::optional<std::jthread> install_signal_handlers(
    std::stop_source stop_source, logging::Logger& logger) {
  sigset_t sigset;
  sigemptyset(&sigset);
  sigaddset(&sigset, SIGINT);
  sigaddset(&sigset, SIGTERM);
  if (::pthread_sigmask(SIG_BLOCK, &sigset, nullptr) != 0) {
    logger.Log(LogLevel::ERROR_LEVEL, "Failed to block termination signals");
    return std::nullopt;
  }

  control::UniqueFd sig_fd(::signalfd(-1, &sigset, SFD_NONBLOCK | SFD_CLOEXEC));
  control::UniqueFd wake_fd(::eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC));
  if (!sig_fd || !wake_fd) {
    logger.Log(LogLevel::ERROR_LEVEL, "Failed to initialize signal watcher");
    return std::nullopt;
  }

  return std::jthread([sig_fd = std::move(sig_fd), wake_fd = std::move(wake_fd),
                       stop_source](std::stop_token st) mutable {
    std::stop_callback wake(
        st, [&wake_fd] { (void)::eventfd_write(wake_fd.get(), 1); });
    pollfd pfds[2] = {{sig_fd.get(), POLLIN, 0}, {wake_fd.get(), POLLIN, 0}};
    while (!st.stop_requested()) {
      const int rc = ::poll(pfds, 2, -1);
      if (rc < 0) {
        if (errno == EINTR) continue;
        break;
      }
      if (rc > 0 && (pfds[0].revents & POLLIN)) {
        signalfd_siginfo info{};
        [[maybe_unused]] const ssize_t n =
            ::read(sig_fd.get(), &info, sizeof(info));
        stop_source.request_stop();
        return;
      }
    }
  });
}

}  // namespace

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

  std::stop_source stop_source;
  auto signal_thread = install_signal_handlers(stop_source, *logger);
  if (!signal_thread) {
    return 1;
  }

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

    auto stop_token = stop_source.get_token();
    if (!stop_token.stop_requested()) {
      auto grpc_logger = logger->WithName("gRPC");
      std::jthread grpc_thread([logger = std::move(grpc_logger), &agent_config,
                                &buffer,
                                &server_connected](std::stop_token st) {
        auto channel = client::Client::CreateChannel(
            agent_config.server_address + ":" +
                std::to_string(agent_config.server_port),
            st);
        if (!channel) {
          if (!st.stop_requested()) {
            logger->Log(LogLevel::ERROR_LEVEL, "Failed to create gRPC channel");
          }
          return;
        }
        server_connected.store(true);
        client::Client grpc_client(channel, agent_config, buffer,
                                   logger->WithName("gRPC Client"));
        grpc_client.Connect(st);
        server_connected.store(false);
      });
      std::stop_callback forward_stop(
          stop_token, [&grpc_thread] { grpc_thread.request_stop(); });

      scheduler.Run(stop_token);
    }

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
