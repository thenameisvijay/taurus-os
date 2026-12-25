#!/bin/bash
# Builds a ready-to-flash Taurus OS image on a Mac or Linux PC with Docker.
#   ./os/build-image.sh path/to/raspios-trixie-arm64-lite.img.xz output-directory
set -euo pipefail
[ $# = 2 ] || { sed -n '2,3s/^# *//p' "$0" >&2; exit 2; }
# The Raspberry Pi OS release this was tested with. Update both when moving to a newer one.
sha256=32c714792587ada27dc9fb56fce9fe6f5232705d2321635ee6866078427e8e34

here="$(cd "$(dirname "$0")/.." && pwd)"
base="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
mkdir -p "$2"; out="$(cd "$2" && pwd)"
if command -v sha256sum >/dev/null; then sum="$(sha256sum "$base")"; else sum="$(shasum -a 256 "$base")"; fi
[ "${sum%% *}" = "$sha256" ] || { echo "$base is not the expected Raspberry Pi OS image" >&2; exit 1; }

case "$(uname -m)" in x86_64) native=linux/amd64 ;; *) native=linux/arm64 ;; esac
docker run --rm --platform "$native" -v "$here:/src:ro" -v taurus-build:/work debian:trixie \
  bash /src/os/image/compile.sh arm64 /work/prebuilt/arm64

# Privileged: the container has to mount the image's partitions.
docker run --rm --privileged --platform linux/arm64 \
  -v "$here:/src:ro" -v "$base:/base.img.xz:ro" -v "$out:/out" -v taurus-build:/work \
  debian:trixie bash /src/os/image/build.sh
