{
  pkgs,
  inputs,
  ...
}:
let
  rev = inputs.self.shortRev or null;
  version = if builtins.isString rev then rev else "unstable";
  nodejs = pkgs.nodejs_24;
  pnpm = pkgs.pnpm;
  src = ../..;
  setSourceRoot = ''
    sourceRoot=$(echo */sources/dashboard)
  '';
in
pkgs.stdenv.mkDerivation {
  pname = "volta-dashboard";
  inherit version src setSourceRoot;

  pnpmDeps = pkgs.fetchPnpmDeps {
    pname = "volta-dashboard";
    inherit
      version
      src
      pnpm
      setSourceRoot
      ;
    fetcherVersion = 3;
    hash = "sha256-q7NzyZeaLwjR8DeKeQpnngEyRRREg1rE7KQn3yJ3CN8=";
  };

  nativeBuildInputs = [
    nodejs
    pnpm
    pkgs.pnpmConfigHook
    pkgs.buf
    pkgs.cacert
  ];

  env = {
    VITE_SERVER_TARGET = "http://localhost:8080";
    SSL_CERT_FILE = "${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt";
  };

  buildPhase = ''
    runHook preBuild
    export PATH="$PWD/node_modules/.bin:${nodejs}/bin:$PATH"
    ${pkgs.buf}/bin/buf generate
    tsc -b
    vp build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/share/volta-dashboard $out/bin
    cp -r dist/. $out/share/volta-dashboard/
    {
      echo '#!/bin/sh'
      echo 'exec ${pkgs.miniserve}/bin/miniserve --index index.html --interfaces 127.0.0.1 -p "''${PORT:-5173}" '"$out"'/share/volta-dashboard "$@"'
    } > $out/bin/volta-dashboard
    chmod +x $out/bin/volta-dashboard
    runHook postInstall
  '';

  meta = {
    description = "Volta dashboard";
    mainProgram = "volta-dashboard";
  };
}
