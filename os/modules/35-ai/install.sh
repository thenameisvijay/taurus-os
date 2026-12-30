# The AI service, the engine that runs models, and the model catalog. No model is included.
if [ -n "${TAURUS_PREBUILT:-}" ]; then
  engine="$TAURUS_PREBUILT/llama-server"
  license="$TAURUS_PREBUILT/llama-server.LICENSE"
else
  . "$TAURUS_SRC/os/image/engine-version"
  if [ "$(cat /usr/lib/taurus/engine-version 2>/dev/null)" = "$ENGINE_COMMIT" ]; then
    engine= # Already up to date.
  else
    apt-get update
    apt-get install -y --no-install-recommends ca-certificates curl cmake ninja-build g++
    # Large, so built on the card rather than in memory. Expect this to take a while.
    build=$(mktemp -d /var/tmp/taurus-engine.XXXXXX)
    trap 'rm -rf "$build"' EXIT
    curl -fsSL --retry 3 -o "$build/src.tar.gz" "https://github.com/ggml-org/llama.cpp/archive/$ENGINE_COMMIT.tar.gz"
    echo "$ENGINE_SHA256  $build/src.tar.gz" | sha256sum -c
    mkdir "$build/src"
    tar -xzf "$build/src.tar.gz" -C "$build/src" --strip-components=1
    chown -R "$TAURUS_USER" "$build"
    harden="-fstack-protector-strong -D_FORTIFY_SOURCE=2"   # As in os/image/compile.sh.
    runuser -u "$TAURUS_USER" -- cmake -S "$build/src" -B "$build/out" -G Ninja -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF -DCMAKE_C_FLAGS="$harden" -DCMAKE_CXX_FLAGS="$harden" -DCMAKE_EXE_LINKER_FLAGS="-static-libgcc -static-libstdc++ -Wl,-z,relro,-z,now" \
      -DGGML_OPENMP=OFF -DLLAMA_OPENSSL=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
      -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF -DLLAMA_BUILD_APP=OFF
    # Two at a time: some files need over 1 GB of memory each.
    runuser -u "$TAURUS_USER" -- ninja -C "$build/out" -j2 llama-server
    engine="$build/out/bin/llama-server"
    license="$build/src/LICENSE"
  fi
fi

getent passwd taurus-ai >/dev/null || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin taurus-ai
install -d /usr/lib/taurus /usr/share/taurus/ai /usr/share/doc/taurus
if [ -n "$engine" ]; then
  install -m 755 "$engine" /usr/lib/taurus/llama-server.new
  mv /usr/lib/taurus/llama-server.new /usr/lib/taurus/llama-server
  install -m 644 "$license" /usr/share/doc/taurus/llama-server.LICENSE
  (. "$TAURUS_SRC/os/image/engine-version"; echo "$ENGINE_COMMIT") > /usr/lib/taurus/engine-version
fi
install -m 755 "$TAURUS_SRC/ai/taurus-ai" /usr/bin/taurus-ai
install -m 644 "$TAURUS_SRC/ai/catalog.json" /usr/share/taurus/ai/catalog.json

install -m 644 taurus-ai.service /etc/systemd/system/taurus-ai.service
# Lets the core service, and nothing else, reach the AI service's socket.
install -d /etc/systemd/system/taurusd.service.d
printf '[Service]\nSupplementaryGroups=taurus-ai\n' > /etc/systemd/system/taurusd.service.d/ai.conf
systemctl daemon-reload
systemctl enable taurus-ai.service
systemctl restart taurus-ai.service taurusd.service
