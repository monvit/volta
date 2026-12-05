{ pkgs, config }:
pkgs.mkShell {
  inputsFrom = [
    config.packages.volta-agent
    config.packages.volta-server
    config.packages.volta-dashboard
    config.process-compose.stack.services.outputs.devShell
  ];
  packages = [
    config.packages.stack
    config.packages.volta-agent
    config.packages.volta-server
    config.packages.volta-dashboard
    config.packages.volta-migrate
    pkgs.curl
  ];
}
