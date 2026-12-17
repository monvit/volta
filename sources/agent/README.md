# Agent

Core maintainer: @FW-Nagorko

## Development Setup

Project is using CMake as build system and vcpkg in Manifest Mode for dependency management.

### 1. Initial Requirements

- **Linux** (Kernel 5.x.+)
- **C++20 Compiler** (GCC 13+/Clang 14+)
- **CMake** (3.16+)
- **Git**

### 2. Vcpkg Installation

```bash
# Clone vcpkg repository
git clone https://github.com/microsoft/vcpkg.git ~/vcpkg

# Run bootstraping script
~/vcpkg/bootstrap-vcpkg.sh

# (Optional) Set VCPKG_ROOT environment variable in .bashrc (or other rc)
# Otherway you will need to enter the path for every single build.
export VCPKG_ROOT=~/vcpkg
```

### 3. Build Project

From `sources/agent`, configure and build with the `default` CMake preset. The
preset uses `$VCPKG_ROOT` to locate vcpkg:

```bash
cmake --preset default
cmake --build --preset default
```

### 4. Run Tests

Tests build by default (`BUILD_TESTING=ON`). After a successful build:

```bash
# Run the discovered GoogleTest suite via CTest
ctest --test-dir build --output-on-failure

# Or run the test binary directly
./build/volta_tests
```

To configure without tests: `cmake --preset default -DBUILD_TESTING=OFF`.

### 5. Run Agent Locally

```bash
./build/voltad --config agent.conf --log-level debug --uuid-path ./agent.uuid
```

`--log-level` accepts `trace`, `debug`, `info`, `warning` (or `warn`), and
`error`; when provided, it overrides `log_level` from the config file.
`--uuid-path` sets the file path where the agent loads and persists its UUID;
when provided, it overrides `uuid_path` from the config file.

A local daemon uses your `$XDG_RUNTIME_DIR` for its control socket. Since
Linux 5.10, only root can read the RAPL `energy_uj` counters, so a daemon run
as your user collects no CPU package power and logs no error. The systemd
service below grants the capability it needs.

## Agent Configuration

`voltad` looks for configuration in this order:

1. `--config PATH`
2. `$VOLTA_CONFIG`
3. `/etc/volta/agent.conf` (optional; missing → built-in defaults)
4. built-in defaults

For local builds, pass the config explicitly:

```bash
./build/voltad --config agent.conf
```

You can use `agent.example.conf` as a starting point.

### Supported keys

- `core_affinity` — either `"all"` or an array of CPU indices/ranges
  (for example `[2, "3-10"]`).
- `interval` — collection interval in milliseconds (`uint32`).
- `server_address` — IP address or resolvable hostname.
- `server_port` — TCP port in range `1..65535`.
- `metrics` — a string or an array of strings.
  Metric names may be written with or without the `METRIC_TYPE_` prefix.
- `time_window` — buffering window in seconds (`float`), and it must be
  greater than the collection interval.
- `log_level` — minimum log level: `trace` (or `noisy`), `debug`, `info`,
  `warning` (or `warn`), or `error`. Defaults to `info`.
- `uuid_path` — file path where the agent persists its assigned UUID.
  Defaults to `"agent.uuid"` (relative to the working directory, which is
  `/var/lib/volta` under the systemd service). Missing parent directories are
  created automatically when saving.

### Example

```toml
core_affinity = [2, "3-10"]
interval = 500
server_address = "localhost"
server_port = 5000
time_window = 2.0
log_level = "info"
uuid_path = "/var/lib/volta/agent.uuid"

metrics = [
  "METRIC_TYPE_CPU_POWER_PACKAGE",
  "GPU_POWER",
]
```

Unknown top-level keys are ignored with a warning.

## Portable Linux Bundle

To build a relocatable archive that does not need package installation, the
pipeline builds on supported Debian 13 (Trixie) and bundles the agent's complete
shared-library closure:

```bash
bash scripts/build-agent-portable.sh
```

The output is `sources/agent/build-portable/volta-agent-portable-amd64.tar.gz`.
Extract it anywhere and run directly from the extracted directory:

```bash
tar -xzf volta-agent-portable-amd64.tar.gz
cd volta-agent-portable-amd64
./volta config init agent.conf  # optional: create a writable config
# Edit agent.conf to set server_address/server_port.
./voltad --config agent.conf
```

The bundle is distro-independent for x86_64 Linux: it includes its own dynamic
loader and shared-library dependencies, so it does not install files or require
apt on the host. It runs against the host kernel and host `/proc` and `/sys`,
so hardware access permissions still apply. NVIDIA GPU metrics require a
compatible host NVIDIA driver/NVML library. See the bundled `README.txt` for
the same instructions.

## Install and Run as a systemd Service

### Build distribution packages

From the repository root, build the package inside a Docker container for the
distribution you want to install it on. The container's compiler and shared
libraries are what end up in the binary, so it does not refer to `/nix/store`.
Debian 13 is written to `sources/agent/build/`, and Ubuntu 26.04 to
`sources/agent/build-ubuntu-26.04/`. Pass another directory as the first
argument when you want the `.deb` somewhere else. Your user needs a running
Docker daemon. The `nix run` forms are the same scripts, with `docker`, `git`,
and `coreutils` added to `PATH`.

```bash
bash scripts/build-agent-deb.sh
bash scripts/build-agent-ubuntu.sh
nix run .#build-agent-deb
nix run .#build-agent-ubuntu
```

There is no Ubuntu 24.04 script, and CI does not build that release. Point the
Debian script at its image if you need a package for it:

```bash
VOLTA_BUILD_IMAGE=ubuntu:24.04 VOLTA_OUTPUT_SUFFIX=-ubuntu-24.04 \
  bash scripts/build-agent-deb.sh
```

The [package workflow](../../.github/workflows/agent_packages.yml) builds the
Debian 13 and Ubuntu 26.04 packages, installs each one in a systemd container,
builds and uploads the portable Linux bundle, and publishes all three artifacts
as GitHub Release assets on pushes to `main`. See the
[Debian builder](../../nix/packages/build-agent-deb/README.md) and
[Ubuntu builder](../../nix/packages/build-agent-ubuntu/README.md) for the same
commands from the point of view of each package.

For manual CPack builds, run on the target distribution and use its native
development libraries (rather than the vcpkg CMake preset) so the package's
shared-library dependencies match that system. From `sources/agent`:

```bash
cmake -S . -B build \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr -DBUILD_TESTING=OFF \
  -DVOLTA_PACKAGE_VERSION=0.1.0 -DVOLTA_PACKAGE_DISTRO_TAG=deb13
cmake --build build --target package
```

For Ubuntu 24.04, build on Ubuntu 24.04 and use
`-DVOLTA_PACKAGE_DISTRO_TAG=ubuntu24.04`. The version
defaults to the project version, and the distro tag defaults to the build
host's `/etc/os-release` when omitted. The resulting filename and Debian
package version include a packaging revision and distro tag, for example
`volta-agent_0.1.0-1~deb13_amd64.deb`. The package installs `voltad`, the
`volta` CLI symlink, the systemd unit, and the sysusers definition. On
installation its post-install script creates the `volta` service account/group
and adds the invoking user (identified through `SUDO_USER` or `PKEXEC_UID`) to
the `volta` group. If installing directly as root without either variable,
add the desired login user manually with `usermod -aG volta USER`. The package
reloads systemd's unit definitions; enable and start the service with
`systemctl enable --now volta-agent`. Upgrades restart the service if it is
already active. `apt remove` stops the service and removes its enablement link;
`apt purge` also clears systemd helper state, but deliberately preserves the
`volta` account, `/var/lib/volta`, and `/etc/volta` to avoid deleting data.
Remove those manually only if you want a complete data reset.

The install uses FHS paths: binaries in `bin`, the
example configuration in `share/volta`, `volta-agent.service` in
`lib/systemd/system`, and the `volta` user definition in `lib/sysusers.d`.
The service runs as the unprivileged `volta` user. Its control socket is
`/run/volta/control.sock`, and its state (`agent.uuid` and export dumps) is
in `/var/lib/volta`.

Configure the install prefix before building so the generated unit points to
the installed binary (for example `/usr/bin/voltad`):

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX=/usr -DBUILD_TESTING=OFF
cmake --build build
sudo cmake --install build
sudo systemd-sysusers                 # creates the volta user/group from sysusers.d
sudo systemctl daemon-reload
sudo /usr/bin/volta config init       # creates /etc/volta/agent.conf, no overwrite
sudo editor /etc/volta/agent.conf    # set your collector server as needed
sudo systemctl enable --now volta-agent
```

`volta config init [PATH]` writes the built-in defaults as TOML and refuses
to replace an existing file. To point the service at another file, set
`VOLTA_CONFIG` with `systemctl edit volta-agent`. The file must be outside
`/home`, because the unit hides it. To compile in a different default path,
configure with `-DVOLTA_CONFIG_PATH=/path/to/agent.conf`.

The service does not run as root. It holds one capability,
`CAP_DAC_READ_SEARCH`, because since Linux 5.10 (CVE-2020-8694) only root can
read `energy_uj` under `/sys/class/powercap`. The capability lets the agent
read any file, but grants no write access. The agent can write only to
`/run/volta` and `/var/lib/volta`, and of the device nodes NVML can open
only `/dev/nvidia*`. If you configure `uuid_path` outside `/var/lib/volta`,
grant the service write access to its parent directory via
`systemctl edit volta-agent` (for example, `ReadWritePaths=/path/to/dir`).

### Service smoke test

```bash
systemctl is-active --quiet volta-agent
systemctl status volta-agent --no-pager
journalctl -u volta-agent -n 30 --no-pager

# Members of the volta group can use the control socket.
sudo usermod -aG volta "$USER"   # log out and back in for the group to apply
volta export start
sleep 2
volta export stop
ls /var/lib/volta/dumps
```

The CLI uses `/run/volta/control.sock` whenever `/run/volta` exists. Set
`VOLTA_CONTROL_SOCKET=/absolute/socket/path` to use a different socket. The
socket is mode `0660` in a `0750` directory, both owned by `volta:volta`, so
root and members of `volta` can control the service. The service writes
dumps to `/var/lib/volta/dumps` and can't write an export anywhere else.

### FAQ

**Q: Do I have to enter `vcpkg install`?**
**A:** No, project is working in Manifest Mode. CMake automatically reads the `vcpkg.json` file and installs whats needed in isolated environment inside build directory.

**Q: I changed `vcpkg.json`, but build see no difference.**
**A:** Clean up CMake cache, and build project once again:

```bash
rm -rf build
cmake -B build -S .
```
