# Ubuntu 26.04 package builder

This builds the same `.deb` in an Ubuntu 26.04 container, so the package gets
Ubuntu's own shared-library dependencies rather than Debian's package names.

Run from the Volta repository root:

```bash
nix run .#build-agent-ubuntu
```

The package is written to `sources/agent/build-ubuntu-26.04/`. An alternate
output directory can be passed as the first argument. Docker must be installed
and its daemon accessible to the current user.

The [agent package workflow](../../../.github/workflows/agent_packages.yml)
builds this package alongside Debian 13, installs it in an Ubuntu systemd-enabled
container, and checks installed paths and that `volta-agent.service` is available
to systemd. On pushes to `main`, the tested package is published as a
commit-specific GitHub Release asset.
