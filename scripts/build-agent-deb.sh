#!/usr/bin/env bash
set -euo pipefail

if ! repo_root=$(git rev-parse --show-toplevel 2>/dev/null); then
  echo "Run this from inside the Volta repository working tree." >&2
  exit 2
fi

agent_src="$repo_root/sources/agent"
proto_src="$repo_root/sources/proto"
if [[ ! -f "$agent_src/CMakeLists.txt" || ! -f "$proto_src/volta.proto" ]]; then
  echo "Expected sources/agent and sources/proto under $repo_root." >&2
  exit 2
fi

build_image=${VOLTA_BUILD_IMAGE:-debian:trixie-slim}
output_dir=${1:-"$agent_src/build${VOLTA_OUTPUT_SUFFIX:-}"}
mkdir -p "$output_dir"
output_dir=$(cd "$output_dir" && pwd)

# Build in the target distro, using its compiler, glibc and libraries. A
# normal nixpkgs build would embed /nix/store paths in the ELF interpreter and
# RUNPATH, which makes the resulting binary unusable on the target system.
docker run --rm \
  --volume "$agent_src:/workspace/agent:ro" \
  --volume "$proto_src:/workspace/proto:ro" \
  --volume "$output_dir:/output:rw" \
  --env HOST_UID="$(id -u)" \
  --env HOST_GID="$(id -g)" \
  --env DEBIAN_FRONTEND=noninteractive \
  --workdir /workspace/agent \
  "$build_image" \
  bash -euo pipefail -c '
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends \
      bash \
      binutils \
      build-essential \
      ca-certificates \
      cmake \
      dpkg-dev \
      file \
      libabsl-dev \
      libc-ares-dev \
      libfmt-dev \
      libgrpc++-dev \
      libprotobuf-dev \
      libre2-dev \
      libspdlog-dev \
      libssl-dev \
      libtomlplusplus-dev \
      protobuf-compiler \
      protobuf-compiler-grpc \
      pkg-config \
      zlib1g-dev
    rm -rf /var/lib/apt/lists/*

    cmake -S /workspace/agent -B /tmp/volta-build \
      -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX=/usr \
      -DBUILD_TESTING=OFF
    cmake --build /tmp/volta-build --target package --parallel "$(nproc)"

    binary=/tmp/volta-build/voltad
    if readelf -l "$binary" | grep -q "/nix/store" ||
       readelf -d "$binary" | grep -q "/nix/store"; then
      echo "Refusing to package an ELF that references /nix/store." >&2
      exit 1
    fi

    cp /tmp/volta-build/*.deb /output/
    chown "$HOST_UID:$HOST_GID" /output/*.deb
  '

printf 'Package(s) built in %s and written to %s\n' "$build_image" "$output_dir"
