{ pkgs, volta-server }:
pkgs.runCommand "volta-migrate"
  {
    meta = {
      description = "Volta database migrator";
      mainProgram = "volta-migrate";
    };
  }
  ''
    mkdir -p $out/bin
    ln -s ${volta-server}/bin/volta-migrate $out/bin/volta-migrate
  ''
