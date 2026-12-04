{
  pkgs,
  inputs,
  ...
}:
let
  rev = inputs.self.shortRev or null;
  version = if builtins.isString rev then rev else "unstable";
in
pkgs.buildGoModule {
  pname = "volta-server";
  inherit version;

  src = ../..;
  modRoot = "sources/server";
  vendorHash = "sha256-wK1ko61axZdItPMFjVuvCWqXA6Fjg2gnqpD+6eORGZQ=";

  env = {
    CGO_ENABLED = "0";
    GOTOOLCHAIN = "local";
  };

  nativeBuildInputs = with pkgs; [
    protobuf
    protoc-gen-go
    protoc-gen-go-grpc
  ];

  subPackages = [
    "cmd/server"
    "cmd/migrate"
  ];

  preBuild = ''
    mkdir -p pb
    protoc \
      -I ../proto \
      -I ${pkgs.protobuf}/include \
      --go_out=paths=source_relative:./pb \
      --go-grpc_out=paths=source_relative:./pb \
      $(find ../proto -name '*.proto')
  '';

  checkPhase = ''
    runHook preCheck
    export GOFLAGS=''${GOFLAGS//-trimpath/}
    go test ./...
    runHook postCheck
  '';

  postInstall = ''
    mv $out/bin/server $out/bin/volta-server
    mv $out/bin/migrate $out/bin/volta-migrate
  '';

  meta = {
    description = "Volta ingest and query server";
    mainProgram = "volta-server";
  };
}
