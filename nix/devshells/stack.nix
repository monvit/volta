{
  pkgs,
  self',
  config,
}:
pkgs.mkShell {
  inputsFrom = [
    self'.packages.volta-agent
    self'.packages.volta-server
    self'.packages.volta-dashboard
    config.process-compose.stack.services.outputs.devShell
  ];
  packages = [
    self'.packages.stack
    self'.packages.volta-agent
    self'.packages.volta-server
    self'.packages.volta-dashboard
    self'.packages.volta-migrate
    pkgs.curl
  ];
}
