#!/bin/bash
# Compiles the native parts of Taurus OS for one architecture. Runs in a Debian 13 container
# of the build machine's own type, cross-compiling, which is far faster than emulation.
#   compile.sh arm64|amd64 output-directory
set -euo pipefail
arch=$1 out=$2
export DEBIAN_FRONTEND=noninteractive
. /src/os/image/engine-version
case $arch in
  arm64) triple=aarch64-linux-gnu; rust=aarch64-unknown-linux-gnu
         # What every Pi 5 has. Without dot-product instructions generation is much slower.
         engine_flags=(-DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16) ;;
  amd64) triple=x86_64-linux-gnu; rust=x86_64-unknown-linux-gnu
         engine_flags=(-DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON) ;;
  *) echo "unknown architecture $arch" >&2; exit 2 ;;
esac
dpkg --add-architecture "$arch"
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl cmake ninja-build cargo \
  "g++-${triple//_/-}" "libstd-rust-dev:$arch" "libc6-dev:$arch" >/dev/null
mkdir -p "$out"

echo "==> AI engine $ENGINE_TAG ($arch)"
src=/work/llama-$ENGINE_TAG
if [ ! -d "$src" ]; then
  curl -fsSL --retry 3 -o /work/engine.tar.gz "https://github.com/ggml-org/llama.cpp/archive/$ENGINE_COMMIT.tar.gz"
  echo "$ENGINE_SHA256  /work/engine.tar.gz" | sha256sum -c
  mkdir "$src.new"; tar -xzf /work/engine.tar.gz -C "$src.new" --strip-components=1; mv "$src.new" "$src"
fi
# It reads model files from the internet, so a memory bug must end it, not take it over.
harden="-fstack-protector-strong -D_FORTIFY_SOURCE=2"
# One self-contained program: no web page, no downloader, no TLS. Taurus OS does those.
cmake -S "$src" -B "/work/engine-$arch" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR="${triple%%-*}" \
  -DCMAKE_C_COMPILER="$triple-gcc" -DCMAKE_CXX_COMPILER="$triple-g++" \
  -DBUILD_SHARED_LIBS=OFF -DCMAKE_C_FLAGS="$harden" -DCMAKE_CXX_FLAGS="$harden" -DCMAKE_EXE_LINKER_FLAGS="-static-libgcc -static-libstdc++ -Wl,-z,relro,-z,now" \
  -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DLLAMA_OPENSSL=OFF -DLLAMA_CURL=OFF \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF -DLLAMA_BUILD_APP=OFF "${engine_flags[@]}" > /work/cmake.log 2>&1 \
  || { tail -30 /work/cmake.log; exit 1; }
ninja -C "/work/engine-$arch" llama-server > /work/ninja.log 2>&1 || { tail -40 /work/ninja.log; exit 1; }
"$triple-strip" -o "$out/llama-server" "/work/engine-$arch/bin/llama-server"
install -m 644 "$src/LICENSE" "$out/llama-server.LICENSE"

echo "==> core service ($arch)"
export "CARGO_TARGET_$(echo "$rust" | tr 'a-z-' 'A-Z_')_LINKER=$triple-gcc"
CARGO_HOME=/work/cargo CARGO_TARGET_DIR=/work/target cargo build --release --locked --target "$rust" \
  --manifest-path /src/core/taurusd/Cargo.toml
install -m 755 "/work/target/$rust/release/taurusd" "$out/taurusd"
ls -l "$out"
