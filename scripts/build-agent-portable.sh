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
output_dir=${1:-"$agent_src/build-portable"}
mkdir -p "$output_dir"
output_dir=$(cd "$output_dir" && pwd)

# Build and collect the complete ELF shared-library closure inside Debian so
# the extracted bundle does not depend on Nix paths or apt-installed libraries.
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
      binutils \
      build-essential \
      ca-certificates \
      cmake \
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
    cmake --build /tmp/volta-build --target volta --parallel "$(nproc)"

    bundle=/tmp/volta-agent-portable-amd64
    mkdir -p "$bundle/libexec" "$bundle/lib"
    install -m 0755 /tmp/volta-build/voltad "$bundle/libexec/voltad"
    install -m 0644 /workspace/agent/agent.example.conf "$bundle/agent.example.conf"

    # Copy every library resolved by ldd, dereferencing distro symlinks so the
    # archive remains valid after extraction to a different filesystem.
    ldd "$bundle/libexec/voltad" | awk '\''
      $2 == "=>" && $3 ~ /^\// { print $3 }
      $1 ~ /^\// { print $1 }
    '\'' | sort -u | while IFS= read -r library; do
      install -m 0644 "$library" "$bundle/lib/$(basename "$library")"
    done

    # NSS modules are loaded by glibc on demand (for example, for DNS) and are
    # absent from the normal ldd dependency list.
    for module in libnss_files.so.2 libnss_dns.so.2; do
      path=$(ldconfig -p | awk -v name="$module" '\''$1 == name { print $NF; exit }'\'')
      if [[ -n "$path" ]]; then
        install -m 0644 "$path" "$bundle/lib/$module"
      fi
    done

    loader=$(find "$bundle/lib" -maxdepth 1 -name "ld-linux-*.so.*" -print -quit)
    if [[ -z "$loader" ]]; then
      echo "Could not locate the bundled glibc dynamic loader." >&2
      exit 1
    fi
    chmod 0755 "$loader"

    cat > "$bundle/volta-launch" <<'\''LAUNCHER'\''
#!/bin/sh
set -eu
app_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
program=$(basename -- "$0")
case "$program" in
  volta) argv0="$app_dir/volta" ;;
  *) argv0="$app_dir/voltad" ;;
esac
loader="$app_dir/lib/ld-linux-x86-64.so.2"
if [ ! -x "$loader" ]; then
  echo "Portable bundle is missing its x86_64 dynamic loader." >&2
  exit 1
fi
if [ -z "${VOLTA_CONTROL_SOCKET:-}" ] &&
   [ -z "${RUNTIME_DIRECTORY:-}" ] &&
   [ -z "${XDG_RUNTIME_DIR:-}" ]; then
  XDG_RUNTIME_DIR="/tmp/volta-runtime-$(id -u)"
  export XDG_RUNTIME_DIR
  mkdir -p "$XDG_RUNTIME_DIR"
  chmod 700 "$XDG_RUNTIME_DIR"
fi
exec "$loader" --library-path "$app_dir/lib" --argv0 "$argv0" \
  "$app_dir/libexec/voltad" "$@"
LAUNCHER
    chmod 0755 "$bundle/volta-launch"
    ln -s volta-launch "$bundle/voltad"
    ln -s volta-launch "$bundle/volta"

    cat > "$bundle/README.txt" <<'\''README'\''
Volta agent — portable Linux x86_64 bundle

No package installation is required. Extract this directory and run:

  ./voltad --help
  ./volta config init agent.conf
  # Edit agent.conf and set server_address/server_port as needed.
  ./voltad --config agent.conf

The bundle includes the agent and its Debian shared-library dependencies.
It runs directly on the host (not in Docker), so it can inspect host /proc and
/sys. It requires an x86_64 Linux kernel; host kernel interfaces and hardware
permissions still apply. GPU power collection additionally requires a host
NVIDIA driver/NVML library. The sample config is provided as
agent.example.conf. The launcher uses /tmp/volta-runtime-UID for its control
socket if no runtime directory is already configured. Nothing is installed.
README

    # Confirm all linked dependencies resolve exclusively from the bundle and
    # that the launchers work before exporting the archive.
    dependency_list=$("$loader" --library-path "$bundle/lib" --list "$bundle/libexec/voltad")
    if printf "%s\\n" "$dependency_list" | grep -q "not found"; then
      echo "Portable bundle has an unresolved shared-library dependency." >&2
      exit 1
    fi
    if printf "%s\\n" "$dependency_list" | grep "=>" | grep -v "$bundle/lib/"; then
      echo "Portable bundle resolves a dependency outside its own lib directory." >&2
      exit 1
    fi
    "$bundle/voltad" --help >/dev/null
    "$bundle/volta" --help >/dev/null

    archive=/output/volta-agent-portable-amd64.tar.gz
    tar -C /tmp -czf "$archive" "$(basename "$bundle")"
    chown "$HOST_UID:$HOST_GID" "$archive"
  '

printf 'Portable Linux bundle written to %s/volta-agent-portable-amd64.tar.gz\n' "$output_dir"
