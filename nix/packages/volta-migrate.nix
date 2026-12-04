{ pkgs, perSystem, ... }:
pkgs.runCommand "volta-migrate"
  {
    meta = {
      description = "Volta database migrator";
      mainProgram = "volta-migrate";
    };
  }
  ''
    mkdir -p $out/bin
    ln -s ${perSystem.self.volta-server}/bin/volta-migrate $out/bin/volta-migrate
  ''
