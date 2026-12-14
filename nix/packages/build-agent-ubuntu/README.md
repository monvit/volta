# Ubuntu 26.04 package builder

This builds the same `.deb` in an Ubuntu 26.04 container, so the package gets
Ubuntu's own shared-library dependencies rather than Debian's package names.
`scripts/build-agent-ubuntu.sh` sets that image and then runs
`scripts/build-agent-deb.sh`.

Run from the Volta repository root:

```bash
bash scripts/build-agent-ubuntu.sh
nix run .#build-agent-ubuntu
```

The package is written to `sources/agent/build-ubuntu-26.04/`. An alternate
output directory can be passed as the first argument. Docker must be installed
and its daemon accessible to the current user.
