{ pkgs, ... }:

pkgs.writeShellApplication {
  name = "build-agent-ubuntu";
  runtimeInputs = with pkgs; [
    docker
    git
    coreutils
  ];
  text = ''
    export VOLTA_BUILD_IMAGE=ubuntu:26.04
    export VOLTA_OUTPUT_SUFFIX=-ubuntu-26.04
    ${builtins.readFile ../../../scripts/build-agent-deb.sh}
  '';
}
