#ifndef VOLTA_AGENT_SRC_DISPATCH_H
#define VOLTA_AGENT_SRC_DISPATCH_H

#include <functional>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace volta::agent::cli {

// Arguments remaining after the matched command path.
using Args = std::span<const char* const>;
using Handler = std::function<int(Args)>;

inline bool IsHelpFlag(std::string_view arg) {
  return arg == "--help" || arg == "-h";
}

struct Command {
  std::string name;
  std::string help;
  std::variant<Handler, std::vector<Command>> action;

  Command(std::string_view name, Handler handler, std::string_view help = "")
      : name(name), help(help), action(std::move(handler)) {}

  Command(std::string_view name, std::vector<Command> subcommands,
          std::string_view help = "")
      : name(name), help(help), action(std::move(subcommands)) {}
};

// Matches argv[1..] down the command tree and runs the leaf handler.
// Prints generated help on --help/-h, on a missing command, or on an unknown
// one.
int Dispatch(int argc, const char* argv[],
             const std::vector<Command>& commands);

}  // namespace volta::agent::cli

#endif
