{ pkgs, packages }:
pkgs.mkShell {
  inputsFrom = [ packages.volta-server ];
  packages = with pkgs; [
    curl
    jq
    gnumake
  ];
}
