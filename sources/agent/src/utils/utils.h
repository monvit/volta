#ifndef VOLTA_AGENT_UTILS_UTILS_H_
#define VOLTA_AGENT_UTILS_UTILS_H_

#include <cstddef>
#include <optional>
#include <string>
#include <string_view>

#include "logger/logger.h"

namespace volta {
namespace agent {
namespace utils {

inline constexpr std::size_t kMaxAliasLength = 64;

void PrintCurrentAffinity(logging::Logger& logger);
bool IsValidIP(const std::string& ip);
bool IsResolvable(const std::string& host);
std::string GenerateUUIDv4();
std::string GetHostname();
// Trims ASCII whitespace. Empty input becomes "". Bytes outside printable
// ASCII (space through ~) and more than kMaxAliasLength bytes become nullopt.
// Mirrors Go server's internal/alias.Normalize for fail-fast CLI/config
// feedback.
std::optional<std::string> NormalizeAlias(std::string_view raw);

}  // namespace utils
}  // namespace agent
}  // namespace volta

#endif  // VOLTA_AGENT_UTILS_UTILS_H_
