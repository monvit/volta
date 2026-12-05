# Debian 13 package builder

This is a Nix-run wrapper around a Debian 13 (Trixie) build container. It uses
Debian's compiler, glibc, development libraries, `dpkg-shlibdeps`, and CPack,
so the resulting ELF does not contain `/nix/store` interpreter or library paths.

From the Volta repository root, run:

```bash
nix run .#build-agent-deb
```

The Debian 13 `.deb` is written to `sources/agent/build/`. Pass another output
directory as the first argument to override that location:

```bash
nix run .#build-agent-deb -- /tmp/volta-debs
```

Docker must be installed and its daemon accessible to the current user. The
container downloads current packages from Debian 13 repositories, then compiles
and packages the checked-out Volta source tree. This produces a package for the
host architecture; it targets Debian 13. To build with another compatible
image, set `VOLTA_BUILD_IMAGE` and, if desired, `VOLTA_OUTPUT_SUFFIX`. For
example, build an Ubuntu 24.04 package with:

```bash
VOLTA_BUILD_IMAGE=ubuntu:24.04 VOLTA_OUTPUT_SUFFIX=-ubuntu-24.04 \
nix run .#build-agent-deb
```

The [agent package workflow](../../../.github/workflows/agent_packages.yml)
builds packages for Debian 13 and Ubuntu 26.04, installs them in
systemd-enabled containers, and checks package paths and service-unit
availability. On pushes to `main`, the tested packages are published as assets
on a commit-specific GitHub Release.
