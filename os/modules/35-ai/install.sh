# The AI service, the engine that runs models, and the model catalog. No model is included.
if [ -n "${AIOS_PREBUILT:-}" ]; then
  engine="$AIOS_PREBUILT/llama-server"
  license="$AIOS_PREBUILT/llama-server.LICENSE"
else
  . "$AIOS_SRC/os/image/engine-version"
  if [ "$(cat /usr/lib/aios/engine-version 2>/dev/null)" = "$ENGINE_COMMIT" ]; then
    engine= # Already up to date.
  else
    apt-get update
    apt-get install -y --no-install-recommends ca-certificates curl cmake ninja-build g++
    # Large, so built on the card rather than in memory. Expect this to take a while.
    build=$(mktemp -d /var/tmp/aios-engine.XXXXXX)
    trap 'rm -rf "$build"' EXIT
    curl -fsSL --retry 3 -o "$build/src.tar.gz" "https://github.com/ggml-org/llama.cpp/archive/$ENGINE_COMMIT.tar.gz"
    echo "$ENGINE_SHA256  $build/src.tar.gz" | sha256sum -c
    mkdir "$build/src"
    tar -xzf "$build/src.tar.gz" -C "$build/src" --strip-components=1
    chown -R "$AIOS_USER" "$build"
    runuser -u "$AIOS_USER" -- cmake -S "$build/src" -B "$build/out" -G Ninja -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF -DCMAKE_EXE_LINKER_FLAGS="-static-libgcc -static-libstdc++" \
      -DGGML_OPENMP=OFF -DLLAMA_OPENSSL=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
      -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF -DLLAMA_BUILD_APP=OFF
    # Two at a time: some files need over 1 GB of memory each.
    runuser -u "$AIOS_USER" -- ninja -C "$build/out" -j2 llama-server
    engine="$build/out/bin/llama-server"
    license="$build/src/LICENSE"
  fi
fi

getent passwd aios-ai >/dev/null || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin aios-ai
install -d /usr/lib/aios /usr/share/aios/ai /usr/share/doc/aios
if [ -n "$engine" ]; then
  install -m 755 "$engine" /usr/lib/aios/llama-server.new
  mv /usr/lib/aios/llama-server.new /usr/lib/aios/llama-server
  install -m 644 "$license" /usr/share/doc/aios/llama-server.LICENSE
  (. "$AIOS_SRC/os/image/engine-version"; echo "$ENGINE_COMMIT") > /usr/lib/aios/engine-version
fi
install -m 755 "$AIOS_SRC/ai/aios-ai" /usr/bin/aios-ai
install -m 644 "$AIOS_SRC/ai/catalog.json" /usr/share/aios/ai/catalog.json

install -m 644 aios-ai.service /etc/systemd/system/aios-ai.service
# Lets the core service, and nothing else, reach the AI service's socket.
install -d /etc/systemd/system/aiosd.service.d
printf '[Service]\nSupplementaryGroups=aios-ai\n' > /etc/systemd/system/aiosd.service.d/ai.conf
systemctl daemon-reload
systemctl enable aios-ai.service
systemctl restart aios-ai.service aiosd.service
