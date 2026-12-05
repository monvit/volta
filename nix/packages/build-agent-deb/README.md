# Debian 13 package builder

This is a Nix-run wrapper around a Debian 13 (Trixie) build container. It uses
Debian's compiler, glibc, development libraries, `dpkg-shlibdeps`, and CPack,
so the resulting ELF does not contain `/nix/store` interpreter or library paths.

From the Volta repository root, run:

```bash
nix run .#build-agent-deb
```

The `.deb` is written to `sources/agent/build/`. Pass another output directory
as the first argument to override that location:

```bash
nix run .#build-agent-deb -- /tmp/volta-debs
```

Docker must be installed and its daemon accessible to the current user. The
container downloads current packages from Debian 13 repositories, then compiles
and packages the checked-out Volta source tree. This produces a package for the
host architecture; it is intended for Debian 13 and compatible newer systems.
