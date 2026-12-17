#include "utils.h"

#include <arpa/inet.h>
#include <netdb.h>
#include <sched.h>
#include <unistd.h>

#include <cerrno>
#include <cstring>
#include <iomanip>
#include <random>
#include <sstream>

namespace volta {
namespace agent {
namespace utils {

void PrintCurrentAffinity(logging::Logger& logger) {
  cpu_set_t set;
  CPU_ZERO(&set);

  if (sched_getaffinity(0, sizeof(set), &set) != 0) {
    logger.Log(logging::LogLevel::ERROR_LEVEL, "sched_getaffinity failed: {}",
               std::strerror(errno));
    return;
  }

  long max_cpus = sysconf(_SC_NPROCESSORS_CONF);
  std::ostringstream affinity;
  for (int i = 0; i < max_cpus; ++i) {
    if (CPU_ISSET(i, &set)) affinity << i << " ";
  }
  logger.Log(logging::LogLevel::INFO_LEVEL, "Current CPU affinity: {}",
             affinity.str());
}

bool IsValidIP(const std::string& ip) {
  sockaddr_in sa4{};
  sockaddr_in6 sa6{};

  return inet_pton(AF_INET, ip.c_str(), &sa4.sin_addr) == 1 ||
         inet_pton(AF_INET6, ip.c_str(), &sa6.sin6_addr) == 1;
}

bool IsResolvable(const std::string& host) {
  addrinfo hints{}, *res = nullptr;
  hints.ai_family = AF_UNSPEC;

  bool ok = getaddrinfo(host.c_str(), nullptr, &hints, &res) == 0;
  freeaddrinfo(res);
  return ok;
}

std::string GenerateUUIDv4() {
  std::random_device rd;
  std::mt19937_64 gen(rd());
  std::uniform_int_distribution<uint64_t> dist;

  uint64_t a = dist(gen);
  uint64_t b = dist(gen);

  // version 4
  a = (a & 0xffffffffffff0fffULL) | 0x0000000000004000ULL;
  // variant 1 (RFC 4122)
  b = (b & 0x3fffffffffffffffULL) | 0x8000000000000000ULL;

  std::ostringstream oss;
  oss << std::hex << std::setfill('0') << std::setw(8) << (a >> 32) << "-"
      << std::setw(4) << ((a >> 16) & 0xffff) << "-" << std::setw(4)
      << (a & 0xffff) << "-" << std::setw(4) << (b >> 48) << "-"
      << std::setw(12) << (b & 0x0000ffffffffffffULL);

  return oss.str();
}

std::string GetHostname() {
  char buf[256];
  if (gethostname(buf, sizeof(buf)) != 0) {
    return "";
  }
  buf[sizeof(buf) - 1] = '\0';
  return std::string(buf);
}

std::optional<std::string> NormalizeAlias(std::string_view raw) {
  constexpr std::string_view kAsciiSpace = " \t\n\v\f\r";
  const auto first = raw.find_first_not_of(kAsciiSpace);
  if (first == std::string_view::npos) return std::string{};
  const auto trimmed =
      raw.substr(first, raw.find_last_not_of(kAsciiSpace) - first + 1);
  if (trimmed.size() > kMaxAliasLength) return std::nullopt;

  for (unsigned char c : trimmed) {
    if (c < 0x20 || c > 0x7E) return std::nullopt;
  }
  return std::string(trimmed);
}

}  // namespace utils
}  // namespace agent
}  // namespace volta
