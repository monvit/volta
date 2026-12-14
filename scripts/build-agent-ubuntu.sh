#!/usr/bin/env bash
set -euo pipefail

export VOLTA_BUILD_IMAGE="${VOLTA_BUILD_IMAGE:-ubuntu:26.04}"
export VOLTA_OUTPUT_SUFFIX="${VOLTA_OUTPUT_SUFFIX:--ubuntu-26.04}"
exec "$(cd "$(dirname "$0")" && pwd)/build-agent-deb.sh" "$@"
