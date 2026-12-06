# Debian 13 package builder

This builds `volta-agent` with Debian 13's compiler, glibc, and libraries,
then packs it with CPack. Run it from the Volta repository root:

```bash
bash scripts/build-agent-deb.sh
bash scripts/build-agent-deb.sh /tmp/volta-debs
nix run .#build-agent-deb
```

With no argument the `.deb` lands in `sources/agent/build/`. The first
argument is another output directory. Your user needs access to the Docker
daemon.

[`scripts/build-agent-ubuntu.sh`](../../../scripts/build-agent-ubuntu.sh) is
this script pointed at Ubuntu 26.04. There is no Ubuntu 24.04 wrapper, so set
the image yourself when you want that release:

```bash
VOLTA_BUILD_IMAGE=ubuntu:24.04 VOLTA_OUTPUT_SUFFIX=-ubuntu-24.04 \
  bash scripts/build-agent-deb.sh
```
