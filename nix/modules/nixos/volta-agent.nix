{ flake, ... }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.volta-agent;
  defaultPackage = flake.packages.${pkgs.stdenv.hostPlatform.system}.volta-agent;
in
{
  options.services.volta-agent = {
    enable = lib.mkEnableOption "Volta monitoring agent";

    package = lib.mkOption {
      type = lib.types.package;
      default = defaultPackage;
      description = "volta-agent package. `nix run` uses the voltad name so the binary stays in daemon mode.";
    };

    settings = lib.mkOption {
      type = lib.types.lines;
      default = "";
      example = ''
        server_address = "localhost"
        server_port = 5000
        log_level = "info"
      '';
      description = "Contents of /etc/volta/agent.conf.";
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.volta = {
      isSystemUser = true;
      group = "volta";
      home = "/var/lib/volta";
      description = "Volta monitoring agent";
    };
    users.groups.volta = { };

    environment.systemPackages = [ cfg.package ];

    environment.etc."volta/agent.conf" = lib.mkIf (cfg.settings != "") {
      text = cfg.settings;
    };

    systemd.services.volta-agent = {
      description = "Volta system monitoring agent";
      wantedBy = [ "multi-user.target" ];
      after = [
        "network-online.target"
        "modprobe@nvidia.service"
      ];
      wants = [
        "network-online.target"
        "modprobe@nvidia.service"
      ];
      environment.LD_LIBRARY_PATH = "/run/opengl-driver/lib";
      serviceConfig = {
        Type = "exec";
        ExecStart = "${cfg.package}/bin/voltad";
        Restart = "on-failure";
        RestartSec = "5s";
        User = "volta";
        Group = "volta";
        SupplementaryGroups = "video";
        RuntimeDirectory = "volta";
        RuntimeDirectoryMode = "0750";
        StateDirectory = "volta volta/dumps";
        StateDirectoryMode = "0750";
        WorkingDirectory = "/var/lib/volta";
        UMask = "0027";
        AmbientCapabilities = "CAP_DAC_READ_SEARCH";
        CapabilityBoundingSet = "CAP_DAC_READ_SEARCH";
        NoNewPrivileges = true;
        DevicePolicy = "closed";
        DeviceAllow = "char-nvidia* rw";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateIPC = true;
        ProtectProc = "invisible";
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        RestrictAddressFamilies = "AF_UNIX AF_INET AF_INET6";
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        RemoveIPC = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged"
        ];
        SystemCallErrorNumber = "EPERM";
      };
    };
  };
}
