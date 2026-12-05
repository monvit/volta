{ pkgs, self' }:
pkgs.mkShell {
  inputsFrom = [ self'.packages.server ];
  packages = with pkgs; [
    curl
    jq
    gnumake
  ];
}
