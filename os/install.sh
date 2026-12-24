#!/bin/bash
# Turns Raspberry Pi OS Lite (64-bit, Debian 13) into AIOS. Safe to run again to update.
#
#   sudo ./os/install.sh                    install every module
#   sudo ./os/install.sh 30-core            run only the named modules
#
# Each os/modules/NN-name/install.sh is one independent feature. Add a directory to
# extend the OS; nothing here needs to change.
set -euo pipefail

die() { echo "aios: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run with sudo"
[ "$(uname -m)" = aarch64 ] || die "needs a 64-bit ARM system, found $(uname -m)"
. /etc/os-release
[ "${VERSION_CODENAME:-}" = trixie ] || die "needs Debian 13 (trixie), found ${PRETTY_NAME:-unknown}"

export AIOS_SRC AIOS_USER
AIOS_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The person who logs in to the desktop: whoever ran sudo, unless set explicitly.
AIOS_USER="${AIOS_USER:-${SUDO_USER:-}}"
# When building an image nobody exists yet: the desktop waits for first-boot setup.
export AIOS_IMAGE="${AIOS_IMAGE:-}"
if [ -z "$AIOS_IMAGE" ]; then
  [ -n "$AIOS_USER" ] && [ "$AIOS_USER" != root ] && id "$AIOS_USER" >/dev/null 2>&1 \
    || die "set AIOS_USER to your normal login name"
fi
export DEBIAN_FRONTEND=noninteractive

modules=("$@")
if [ ${#modules[@]} = 0 ]; then
  for d in "$AIOS_SRC"/os/modules/*/; do modules+=("$(basename "$d")"); done
fi
for m in "${modules[@]}"; do
  [ -f "$AIOS_SRC/os/modules/$m/install.sh" ] || die "no module '$m'"
done
for m in "${modules[@]}"; do
  echo "==> $m"
  (cd "$AIOS_SRC/os/modules/$m" && bash -euo pipefail ./install.sh) || die "module $m failed; fix the cause and run again"
done
[ -n "$AIOS_IMAGE" ] || echo "AIOS is installed. Restart to start the desktop: sudo reboot"
