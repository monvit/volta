{
  pkgs,
  inputs,
  ...
}:
let
  rev = inputs.self.shortRev or null;
  version = if builtins.isString rev then rev else "unstable";
in
pkgs.stdenv.mkDerivation {
  pname = "volta-agent";
  inherit version;

  src = ../..;

  nativeBuildInputs = with pkgs; [
    cmake
    ninja
    pkg-config
    protobuf
    grpc
    addDriverRunpath
  ];

  buildInputs = with pkgs; [
    grpc
    protobuf
    fmt
    spdlog
    tomlplusplus
    openssl
    zlib
    c-ares
    re2
    abseil-cpp
  ];

  preConfigure = ''
    cd sources/agent
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p "$out/bin"
    install -m755 volta "$out/bin/volta"
    ln -s volta "$out/bin/voltad"
    runHook postInstall
  '';

  postFixup = ''
    addDriverRunpath "$out/bin/volta"
  '';

  meta = {
    description = "Volta host metrics agent";
    mainProgram = "voltad";
    platforms = pkgs.lib.platforms.linux;
  };
}
