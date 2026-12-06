{
  inputs,
  config,
  pkgs,
}:
let
  pg = config.process-compose.stack.services.postgres.postgres;
  dbDsn = "postgres://${pg.superuser}@${pg.listen_addresses}:${toString pg.port}/volta?sslmode=disable";
in
{
  imports = [ inputs.services-flake.processComposeModules.default ];

  cli.options = {
    no-server = false;
    port = 8081;
  };

  services.postgres.postgres = {
    enable = true;
    superuser = "volta";
    listen_addresses = "127.0.0.1";
    port = 5432;
    extensions = ext: [ ext.timescaledb ];
    settings.shared_preload_libraries = "timescaledb";
    initialDatabases = [
      { name = "volta"; }
    ];
  };

  settings.processes = {
    migrate = {
      command = pkgs.writeShellApplication {
        name = "volta-migrate-up";
        runtimeInputs = [ config.packages.migrate ];
        text = ''
          volta-migrate up
        '';
      };
      environment.DB_DSN = dbDsn;
      depends_on.postgres.condition = "process_healthy";
      availability.restart = "no";
    };

    analysis = {
      command = config.packages.analysis;
      environment = {
        HOST = "127.0.0.1";
        PORT = "8000";
      };
      readiness_probe = {
        http_get = {
          host = "127.0.0.1";
          scheme = "http";
          path = "/healthz";
          port = 8000;
        };
        initial_delay_seconds = 0;
        period_seconds = 1;
        timeout_seconds = 2;
        success_threshold = 1;
        failure_threshold = 30;
      };
      shutdown.timeout_seconds = 10;
    };

    server = {
      command = pkgs.writeShellApplication {
        name = "volta-server-dev";
        runtimeInputs = [
          pkgs.coreutils
          config.packages.server
        ];
        text = ''
          mkdir -p data/server
          cd data/server
          exec volta-server
        '';
      };
      environment = {
        DB_ENABLED = "true";
        DB_DSN = dbDsn;
        DB_RETENTION_DAYS = "30";
        ANALYSIS_ENABLED = "true";
        ANALYSIS_URL = "http://127.0.0.1:8000";
      };
      depends_on = {
        migrate.condition = "process_completed_successfully";
        analysis.condition = "process_healthy";
      };
      readiness_probe = {
        http_get = {
          host = "127.0.0.1";
          scheme = "http";
          path = "/api/agents";
          port = 8080;
        };
        initial_delay_seconds = 0;
        period_seconds = 1;
        timeout_seconds = 2;
        success_threshold = 1;
        failure_threshold = 30;
      };
      shutdown.timeout_seconds = 10;
    };

    agent = {
      command = pkgs.writeShellApplication {
        name = "voltad-dev";
        runtimeInputs = [
          pkgs.coreutils
          config.packages.agent
        ];
        text = ''
          mkdir -p data/agent
          cd data/agent
          exec voltad
        '';
      };
      depends_on.server.condition = "process_healthy";
      shutdown.timeout_seconds = 10;
    };

    dashboard = {
      command = config.packages.dashboard;
      environment.PORT = "5173";
      depends_on.server.condition = "process_started";
      readiness_probe = {
        http_get = {
          host = "127.0.0.1";
          scheme = "http";
          path = "/";
          port = 5173;
        };
        initial_delay_seconds = 0;
        period_seconds = 1;
        timeout_seconds = 2;
        success_threshold = 1;
        failure_threshold = 20;
      };
    };
  };
}
