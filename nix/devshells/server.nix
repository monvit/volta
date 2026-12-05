{ pkgs, self' }:
pkgs.mkShell {
  inputsFrom = [ self'.packages.volta-server ];
  packages = with pkgs; [
    curl
    jq
    gnumake
  ];
}
