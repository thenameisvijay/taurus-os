# The system service, its UI files and the bundled extensions.
crate="$AIOS_SRC/core/aiosd"
if [ -n "${AIOS_PREBUILT:-}" ]; then
  binary="$AIOS_PREBUILT/aiosd"
else
  if ! command -v cargo >/dev/null; then
    apt-get update
    apt-get install -y --no-install-recommends cargo gcc libc6-dev
  fi
  # Build as the normal user, in RAM, so compiler output does not wear the card.
  build=$(mktemp -d /tmp/aios-build.XXXXXX)
  trap 'rm -rf "$build"' EXIT
  chown "$AIOS_USER" "$build"
  runuser -u "$AIOS_USER" -- env HOME="$(getent passwd "$AIOS_USER" | cut -d: -f6)" CARGO_TARGET_DIR="$build" cargo build --release --locked --manifest-path "$crate/Cargo.toml"
  binary="$build/release/aiosd"
fi

getent passwd aiosd >/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin aiosd
install -m 755 "$binary" /usr/bin/aiosd.new
mv /usr/bin/aiosd.new /usr/bin/aiosd

install -d /etc/aios/extensions /usr/lib/aios /usr/share/aios
[ -f /etc/aios/aios.json ] || install -m 644 "$AIOS_SRC/config/aios.json" /etc/aios/aios.json
# These two directories belong to AIOS. Local extensions go in /etc/aios/extensions.
rm -rf /usr/lib/aios/extensions /usr/share/aios/ui
cp -r "$AIOS_SRC/extensions" /usr/lib/aios/extensions
cp -r "$AIOS_SRC/shell/ui" /usr/share/aios/ui
chown -R root:root /usr/lib/aios /usr/share/aios
chmod -R u=rwX,go=rX /usr/lib/aios /usr/share/aios

install -m 644 aiosd.service /etc/systemd/system/aiosd.service
systemctl daemon-reload
systemctl enable aiosd.service
systemctl restart aiosd.service
