#include "cli/dispatch.h"

#include <algorithm>
#include <iostream>

namespace volta::agent::cli {
namespace {

bool IsHelpFlag(std::string_view s) { return s == "--help" || s == "-h"; }

void PrintGroupHelp(std::ostream& os, const std::string& path,
                    const std::vector<Command>& commands) {
  os << "Usage: " << path << " <command> [args...]\n\nCommands:\n";
  size_t width = 0;
  for (const auto& c : commands) width = std::max(width, c.name.size());
  for (const auto& c : commands) {
    os << "  " << c.name << std::string(width - c.name.size() + 2, ' ')
       << c.help << "\n";
  }
}

void PrintLeafHelp(std::ostream& os, const std::string& path,
                   const Command& cmd) {
  os << "Usage: " << path << " [args...]\n";
  if (!cmd.help.empty()) os << "\n" << cmd.help << "\n";
}

int DispatchImpl(Args args, const std::vector<Command>& commands,
                 const std::string& path) {
  if (args.empty()) {
    std::cerr << "error: missing command\n";
    PrintGroupHelp(std::cerr, path, commands);
    return 1;
  }
  const std::string_view name = args[0];
  if (IsHelpFlag(name)) {
    PrintGroupHelp(std::cout, path, commands);
    return 0;
  }
  const auto it =
      std::find_if(commands.begin(), commands.end(),
                   [&](const Command& c) { return c.name == name; });
  if (it == commands.end()) {
    std::cerr << "error: unknown command '" << name << "'\n";
    PrintGroupHelp(std::cerr, path, commands);
    return 1;
  }

  const std::string child_path = path + " " + it->name;
  const Args rest = args.subspan(1);

  if (const auto* group = std::get_if<std::vector<Command>>(&it->action)) {
    return DispatchImpl(rest, *group, child_path);
  }
  if (!rest.empty() && IsHelpFlag(rest[0])) {
    PrintLeafHelp(std::cout, child_path, *it);
    return 0;
  }
  return std::get<Handler>(it->action)(rest);
}

}  // namespace

int Dispatch(int argc, const char* argv[],
             const std::vector<Command>& commands) {
  return DispatchImpl(Args(argv + 1, argc > 0 ? argc - 1 : 0), commands,
                      argc > 0 ? argv[0] : "volta");
}

}  // namespace volta::agent::cli
