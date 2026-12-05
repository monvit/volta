{
  description = "Nix flake for @monvit/volta";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-parts.url = "github:hercules-ci/flake-parts";
    process-compose-flake.url = "github:Platonic-Systems/process-compose-flake";
    services-flake.url = "github:juspay/services-flake";

    nix-vite-plus.url = "github:ryoppippi/nix-vite-plus";
    nix-vite-plus.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs =
    inputs:
    inputs.flake-parts.lib.mkFlake { inherit inputs; } {
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
        "x86_64-darwin"
      ];
      imports = [ inputs.process-compose-flake.flakeModule ];
      perSystem =
        {
          pkgs,
          config,
          system,
          ...
        }:
        {
          _module.args.pkgs = import inputs.nixpkgs {
            inherit system;
            config.allowUnfree = true;
            overlays = [ inputs.nix-vite-plus.overlays.default ];
          };

          formatter = pkgs.nixfmt-tree;

          packages = {
            volta-agent = pkgs.callPackage ./nix/packages/volta-agent.nix { inherit inputs; };
            volta-server = pkgs.callPackage ./nix/packages/volta-server.nix { inherit inputs; };
            volta-dashboard = pkgs.callPackage ./nix/packages/volta-dashboard.nix { inherit inputs; };
            volta-migrate = pkgs.callPackage ./nix/packages/volta-migrate.nix {
              volta-server = config.packages.volta-server;
            };
            default = config.packages.stack;
          };

          devShells = {
            agent = import ./nix/devshells/agent.nix {
              inherit pkgs;
              packages = config.packages;
            };
            server = import ./nix/devshells/server.nix {
              inherit pkgs;
              packages = config.packages;
            };
            dashboard = import ./nix/devshells/dashboard.nix {
              inherit pkgs;
              packages = config.packages;
            };
            stack = import ./nix/devshells/stack.nix { inherit pkgs config; };
            default = config.devShells.stack;
          };

          process-compose.stack = import ./nix/process-compose/stack.nix {
            inherit inputs config pkgs;
          };
        };

      flake.nixosModules.volta-agent = import ./nix/modules/nixos/volta-agent.nix {
        flake = inputs.self;
      };
    };
}
