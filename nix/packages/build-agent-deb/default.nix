{ pkgs, ... }:

pkgs.writeShellApplication {
  name = "build-agent-deb";
  runtimeInputs = with pkgs; [
    docker
    git
    coreutils
  ];
  text = builtins.readFile ../../../scripts/build-agent-deb.sh;
}
