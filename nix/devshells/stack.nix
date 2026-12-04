{ pkgs, perSystem }:
let
  postgres = pkgs.postgresql_17.withPackages (ps: [ ps.timescaledb ]);
in
pkgs.mkShell {
  inputsFrom = [
    perSystem.self.volta-agent
    perSystem.self.volta-server
    perSystem.self.volta-dashboard
  ];

  packages = [
    pkgs.process-compose
    postgres
    perSystem.self.volta-agent
    perSystem.self.volta-server
    perSystem.self.volta-dashboard
    perSystem.self.volta-migrate
    pkgs.curl
  ];

  shellHook = ''
    mkdir -p .data/postgres .data/server .data/agent
    echo "Start the stack with: process-compose up -f nix/devshells/process-compose.yaml -p 8081"
  '';
}
