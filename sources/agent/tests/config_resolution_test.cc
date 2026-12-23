#include "config/config_resolution.h"

#include <unistd.h>

#include <cerrno>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <optional>
#include <string>

#include "cli/cli.h"
#include "collectors/collector.h"
#include "config/config_loader.h"
#include "gtest/gtest.h"
#include "utils/utils.h"

namespace volta {
namespace agent {
namespace config {
namespace {

class TempDir {
 public:
  explicit TempDir(const std::string& prefix)
      : path_(std::filesystem::temp_directory_path() /
              (prefix + "-" + std::to_string(++counter_))) {
    std::filesystem::create_directories(path_);
  }
  ~TempDir() { std::filesystem::remove_all(path_); }
  const std::filesystem::path& path() const { return path_; }

 private:
  inline static int counter_ = 0;
  std::filesystem::path path_;
};

std::filesystem::path WriteFile(const std::filesystem::path& dir,
                                const std::string& name,
                                const std::string& body) {
  auto p = dir / name;
  std::ofstream out(p);
  out << body;
  return p;
}

class RestoredPermissions {
 public:
  RestoredPermissions(const std::filesystem::path& path,
                      std::filesystem::perms restore_perms)
      : path_(path), restore_perms_(restore_perms) {}
  ~RestoredPermissions() {
    std::error_code ec;
    std::filesystem::permissions(path_, restore_perms_,
                                 std::filesystem::perm_options::replace, ec);
  }

 private:
  std::filesystem::path path_;
  std::filesystem::perms restore_perms_;
};

class RestoredCurrentPath {
 public:
  explicit RestoredCurrentPath(const std::filesystem::path& path)
      : original_(std::filesystem::current_path()) {
    std::filesystem::current_path(path);
  }
  ~RestoredCurrentPath() {
    std::error_code ec;
    std::filesystem::current_path(original_, ec);
  }

 private:
  std::filesystem::path original_;
};

class ConfigResolutionTest : public ::testing::Test {
 protected:
  void SetUp() override {
    if (const char* v = std::getenv(kConfigEnvVar)) {
      saved_env_ = v;
    }
    unsetenv(kConfigEnvVar);
  }

  void TearDown() override {
    if (saved_env_) {
      setenv(kConfigEnvVar, saved_env_->c_str(), 1);
    } else {
      unsetenv(kConfigEnvVar);
    }
  }

  void SetConfigEnv(const std::string& value) {
    ASSERT_EQ(setenv(kConfigEnvVar, value.c_str(), 1), 0);
  }

  TempDir tmp_{"volta-config-test"};
  std::filesystem::path system_path_{tmp_.path() / "etc-volta-agent.conf"};
  std::optional<std::string> saved_env_;
};

TEST_F(ConfigResolutionTest, DefaultMetricsAreCollectorSupported) {
  const auto defaults = ConfigLoader::LoadDefaultConfig();
  EXPECT_EQ(defaults.requestedMetrics,
            collectors::CollectorRegistry::Instance().SatisfiableMetrics());
  EXPECT_FALSE(defaults.requestedMetrics.empty());
}

TEST_F(ConfigResolutionTest, SerializesAndReloadsDefaultConfig) {
  const auto defaults = ConfigLoader::LoadDefaultConfig();
  const auto path = WriteFile(tmp_.path(), "defaults.conf",
                              ConfigLoader::SerializeConfig(defaults));
  const auto reloaded = ConfigLoader::LoadConfig(path);

  EXPECT_EQ(reloaded.collection_interval, defaults.collection_interval);
  EXPECT_EQ(reloaded.server_address, defaults.server_address);
  EXPECT_EQ(reloaded.server_port, defaults.server_port);
  EXPECT_EQ(reloaded.requestedMetrics, defaults.requestedMetrics);
  EXPECT_EQ(reloaded.buffered_time_window, defaults.buffered_time_window);
  EXPECT_EQ(reloaded.log_level, defaults.log_level);
  EXPECT_EQ(reloaded.uuid_path, defaults.uuid_path);
  for (int cpu = 0; cpu < CPU_SETSIZE; ++cpu) {
    EXPECT_EQ(CPU_ISSET(cpu, &reloaded.core_affinity),
              CPU_ISSET(cpu, &defaults.core_affinity));
  }
}

TEST_F(ConfigResolutionTest, LoadsLoggingOptions) {
  const auto config_path =
      WriteFile(tmp_.path(), "logging.conf", "log_level = \"debug\"\n");

  const auto loaded = ConfigLoader::LoadConfig(config_path);
  EXPECT_EQ(loaded.log_level, logging::LogLevel::DEBUG_LEVEL);
}

TEST_F(ConfigResolutionTest, LoadsUuidPathOption) {
  const auto custom_path = tmp_.path() / "custom" / "my-agent.uuid";
  const auto config_path =
      WriteFile(tmp_.path(), "uuid.conf",
                "uuid_path = \"" + custom_path.string() + "\"\n");

  const auto loaded = ConfigLoader::LoadConfig(config_path);
  EXPECT_EQ(loaded.uuid_path, custom_path);

  const auto empty_config =
      WriteFile(tmp_.path(), "uuid-empty.conf", "uuid_path = \"\"\n");
  EXPECT_EQ(ConfigLoader::LoadConfig(empty_config).uuid_path,
            std::filesystem::path(Config::kDefaultUuidPath));

  const auto wrong_type =
      WriteFile(tmp_.path(), "uuid-int.conf", "uuid_path = 123\n");
  EXPECT_EQ(ConfigLoader::LoadConfig(wrong_type).uuid_path,
            std::filesystem::path(Config::kDefaultUuidPath));
}

TEST_F(ConfigResolutionTest, ParseAgentOptions) {
  const char* argv1[] = {"prog", "--config", "/a.conf"};
  auto o1 = cli::ParseAgentOptions(3, argv1);
  ASSERT_TRUE(o1.has_value());
  EXPECT_EQ(*o1->config_path, "/a.conf");

  const char* argv2[] = {"prog", "--config=/b.conf"};
  auto o2 = cli::ParseAgentOptions(2, argv2);
  ASSERT_TRUE(o2.has_value());
  EXPECT_EQ(*o2->config_path, "/b.conf");

  const char* argv3[] = {"prog", "--config"};
  EXPECT_FALSE(cli::ParseAgentOptions(2, argv3).has_value());

  const char* argv4[] = {"prog", "--help"};
  auto o4 = cli::ParseAgentOptions(2, argv4);
  ASSERT_TRUE(o4.has_value());
  EXPECT_TRUE(o4->show_help);

  const char* argv5[] = {"prog", "--unknown"};
  EXPECT_FALSE(cli::ParseAgentOptions(2, argv5).has_value());

  const char* argv6[] = {"prog", "--log-level", "DEBUG"};
  auto o6 = cli::ParseAgentOptions(3, argv6);
  ASSERT_TRUE(o6.has_value());
  EXPECT_EQ(o6->log_level, logging::LogLevel::DEBUG_LEVEL);

  const char* argv7[] = {"prog", "--log-level=warn"};
  auto o7 = cli::ParseAgentOptions(2, argv7);
  ASSERT_TRUE(o7.has_value());
  EXPECT_EQ(o7->log_level, logging::LogLevel::WARNING_LEVEL);

  const char* argv8[] = {"prog", "--log-level", "invalid"};
  EXPECT_FALSE(cli::ParseAgentOptions(3, argv8).has_value());

  const char* argv9[] = {"prog", "--alias", "  lab-box  "};
  auto o9 = cli::ParseAgentOptions(3, argv9);
  ASSERT_TRUE(o9.has_value());
  EXPECT_EQ(o9->alias, "lab-box");

  const char* argv10[] = {"prog", "--alias=lab-2"};
  auto o10 = cli::ParseAgentOptions(2, argv10);
  ASSERT_TRUE(o10.has_value());
  EXPECT_EQ(o10->alias, "lab-2");

  const char* argv11[] = {"prog", "--alias=węzeł-2"};
  EXPECT_FALSE(cli::ParseAgentOptions(2, argv11).has_value());

  const char* argv12[] = {"prog", "--alias="};
  EXPECT_FALSE(cli::ParseAgentOptions(2, argv12).has_value());

  const char* argv13[] = {"prog", "--uuid-path", "/var/lib/volta/custom.uuid"};
  auto o13 = cli::ParseAgentOptions(3, argv13);
  ASSERT_TRUE(o13.has_value());
  ASSERT_TRUE(o13->uuid_path.has_value());
  EXPECT_EQ(*o13->uuid_path, "/var/lib/volta/custom.uuid");

  const char* argv14[] = {"prog", "--uuid-path=/tmp/agent.uuid"};
  auto o14 = cli::ParseAgentOptions(2, argv14);
  ASSERT_TRUE(o14.has_value());
  ASSERT_TRUE(o14->uuid_path.has_value());
  EXPECT_EQ(*o14->uuid_path, "/tmp/agent.uuid");

  const char* argv15[] = {"prog", "--uuid-path"};
  EXPECT_FALSE(cli::ParseAgentOptions(2, argv15).has_value());

  const char* argv16[] = {"prog", "--uuid-path", ""};
  EXPECT_FALSE(cli::ParseAgentOptions(3, argv16).has_value());

  const char* argv17[] = {"prog", "--uuid-path="};
  EXPECT_FALSE(cli::ParseAgentOptions(2, argv17).has_value());
}

TEST_F(ConfigResolutionTest, ResolutionPrecedence) {
  auto cli_file = WriteFile(tmp_.path(), "cli.conf", "from=cli\n");
  auto env_file = WriteFile(tmp_.path(), "env.conf", "from=env\n");
  WriteFile(system_path_.parent_path(), system_path_.filename().string(),
            "from=system\n");
  SetConfigEnv(env_file.string());

  auto resolved = ResolveConfig(cli_file, system_path_);
  ASSERT_TRUE(resolved.path.has_value());
  EXPECT_EQ(*resolved.path, cli_file);
  EXPECT_EQ(resolved.source, ConfigSource::kCli);

  unsetenv(kConfigEnvVar);
  resolved = ResolveConfig(std::nullopt, system_path_);
  ASSERT_TRUE(resolved.path.has_value());
  EXPECT_EQ(*resolved.path, system_path_);
  EXPECT_EQ(resolved.source, ConfigSource::kSystem);

  SetConfigEnv(env_file.string());
  resolved = ResolveConfig(std::nullopt, system_path_);
  ASSERT_TRUE(resolved.path.has_value());
  EXPECT_EQ(*resolved.path, env_file);
  EXPECT_EQ(resolved.source, ConfigSource::kEnvironment);
}

TEST_F(ConfigResolutionTest, DefaultsWhenNothingPresent) {
  std::error_code ec;
  std::filesystem::remove(system_path_, ec);

  auto resolved = ResolveConfig(std::nullopt, system_path_);
  EXPECT_FALSE(resolved.path.has_value());
  EXPECT_EQ(resolved.source, ConfigSource::kBuiltinDefaults);
}

TEST_F(ConfigResolutionTest, InvalidExplicitSourcesFail) {
  try {
    ResolveConfig(tmp_.path() / "missing.conf", system_path_);
    FAIL();
  } catch (const ResolutionError& e) {
    EXPECT_EQ(e.errno_code, ENOENT);
  }

  SetConfigEnv((tmp_.path() / "missing.conf").string());
  try {
    ResolveConfig(std::nullopt, system_path_);
    FAIL();
  } catch (const ResolutionError& e) {
    EXPECT_EQ(e.errno_code, ENOENT);
  }

  SetConfigEnv("");
  try {
    ResolveConfig(std::nullopt, system_path_);
    FAIL();
  } catch (const ResolutionError& e) {
    EXPECT_EQ(e.errno_code, EINVAL);
  }
}

TEST_F(ConfigResolutionTest, UnreadableExplicit) {
  if (geteuid() == 0) {
    GTEST_SKIP() << "permission checks are bypassed by root";
  }

  auto p = WriteFile(tmp_.path(), "secret.conf", "x\n");
  std::filesystem::permissions(p, std::filesystem::perms::none,
                               std::filesystem::perm_options::replace);
  RestoredPermissions restore{p, std::filesystem::perms::owner_all};

  EXPECT_THROW(ResolveConfig(p, system_path_), ResolutionError);
}

TEST_F(ConfigResolutionTest, UnreadableSystemPathDoesNotFallback) {
  if (geteuid() == 0) {
    GTEST_SKIP() << "permission checks are bypassed by root";
  }

  auto p = WriteFile(system_path_.parent_path(),
                     system_path_.filename().string(), "from=system\n");
  std::filesystem::permissions(p, std::filesystem::perms::none,
                               std::filesystem::perm_options::replace);
  RestoredPermissions restore{p, std::filesystem::perms::owner_all};

  EXPECT_THROW(ResolveConfig(std::nullopt, system_path_), ResolutionError);
}

TEST_F(ConfigResolutionTest, RelativeConfigPath) {
  WriteFile(tmp_.path(), "rel.conf", "relative=yes\n");
  RestoredCurrentPath cwd(tmp_.path());

  auto resolved =
      ResolveConfig(std::filesystem::path("rel.conf"), system_path_);
  ASSERT_TRUE(resolved.path.has_value());
  EXPECT_EQ(*resolved.path, std::filesystem::path("rel.conf"));
  EXPECT_EQ(resolved.source, ConfigSource::kCli);
}

TEST_F(ConfigResolutionTest, LoadsAndSerializesAlias) {
  const auto path =
      WriteFile(tmp_.path(), "alias.conf", "alias = \"  lab-gpu-01  \"\n");
  const auto loaded = ConfigLoader::LoadConfig(path);
  ASSERT_TRUE(loaded.alias.has_value());
  EXPECT_EQ(*loaded.alias, "lab-gpu-01");

  const auto serialized_path = WriteFile(tmp_.path(), "roundtrip.conf",
                                         ConfigLoader::SerializeConfig(loaded));
  const auto reloaded = ConfigLoader::LoadConfig(serialized_path);
  ASSERT_TRUE(reloaded.alias.has_value());
  EXPECT_EQ(*reloaded.alias, "lab-gpu-01");
}

TEST_F(ConfigResolutionTest, RejectsInvalidAliasInConfig) {
  const std::string too_long(utils::kMaxAliasLength + 1, 'a');
  EXPECT_FALSE(
      ConfigLoader::LoadConfig(
          WriteFile(tmp_.path(), "long.conf", "alias = \"" + too_long + "\"\n"))
          .alias.has_value());
  EXPECT_FALSE(ConfigLoader::LoadConfig(WriteFile(tmp_.path(), "ctrl.conf",
                                                  "alias = \"node\\n1\"\n"))
                   .alias.has_value());
  EXPECT_FALSE(ConfigLoader::LoadConfig(
                   WriteFile(tmp_.path(), "empty.conf", "alias = \"   \"\n"))
                   .alias.has_value());

  const std::string max_len(utils::kMaxAliasLength, 'a');
  const auto max_loaded = ConfigLoader::LoadConfig(
      WriteFile(tmp_.path(), "max.conf", "alias = \"  " + max_len + "  \"\n"));
  ASSERT_TRUE(max_loaded.alias.has_value());
  EXPECT_EQ(*max_loaded.alias, max_len);
}

}  // namespace
}  // namespace config
}  // namespace agent
}  // namespace volta
