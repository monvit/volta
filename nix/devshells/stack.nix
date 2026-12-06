{
  pkgs,
  self',
  config,
}:
pkgs.mkShell {
  inputsFrom = [
    self'.packages.agent
    self'.packages.server
    self'.packages.dashboard
    self'.packages.analysis
    config.process-compose.stack.services.outputs.devShell
  ];
  packages = [
    self'.packages.stack
    self'.packages.agent
    self'.packages.server
    self'.packages.dashboard
    self'.packages.analysis
    self'.packages.migrate
    pkgs.curl
  ];
}
