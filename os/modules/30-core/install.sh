# The system service, its UI files and the bundled extensions.
crate="$TAURUS_SRC/core/taurusd"
if [ -n "${TAURUS_PREBUILT:-}" ]; then
  binary="$TAURUS_PREBUILT/taurusd"
else
  if ! command -v cargo >/dev/null; then
    apt-get update
    apt-get install -y --no-install-recommends cargo gcc libc6-dev
  fi
  # Build as the normal user, in RAM, so compiler output does not wear the card.
  build=$(mktemp -d /tmp/taurus-build.XXXXXX)
  trap 'rm -rf "$build"' EXIT
  chown "$TAURUS_USER" "$build"
  runuser -u "$TAURUS_USER" -- env HOME="$(getent passwd "$TAURUS_USER" | cut -d: -f6)" CARGO_TARGET_DIR="$build" cargo build --release --locked --manifest-path "$crate/Cargo.toml"
  binary="$build/release/taurusd"
fi

getent passwd taurusd >/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin taurusd
install -m 755 "$binary" /usr/bin/taurusd.new
mv /usr/bin/taurusd.new /usr/bin/taurusd

install -d /etc/taurus/extensions /usr/lib/taurus /usr/share/taurus
[ -f /etc/taurus/taurus.json ] || install -m 644 "$TAURUS_SRC/config/taurus.json" /etc/taurus/taurus.json
# These two directories belong to Taurus OS. Local extensions go in /etc/taurus/extensions.
rm -rf /usr/lib/taurus/extensions /usr/share/taurus/ui
cp -r "$TAURUS_SRC/extensions" /usr/lib/taurus/extensions
cp -r "$TAURUS_SRC/shell/ui" /usr/share/taurus/ui
chown -R root:root /usr/lib/taurus /usr/share/taurus
chmod -R u=rwX,go=rX /usr/lib/taurus /usr/share/taurus

install -m 644 taurusd.service taurus-helper.service taurus-country@.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable taurus-helper.service taurusd.service
systemctl restart taurus-helper.service taurusd.service
