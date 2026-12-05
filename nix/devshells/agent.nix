{ pkgs, self' }:
pkgs.mkShell {
  inputsFrom = [ self'.packages.volta-agent ];
  packages = with pkgs; [
    gnumake
    git
    clang-tools
    cppcheck
    gtest
  ];
  shellHook = ''
    if [ -d /usr/lib/wsl/lib ]; then
      export LD_LIBRARY_PATH="/usr/lib/wsl/lib''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    fi
  '';
}
