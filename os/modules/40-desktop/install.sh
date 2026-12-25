# The graphical session: greetd logs in, labwc manages windows, taurus-shell is the desktop.
apt-get update
apt-get install -y --no-install-recommends \
  greetd labwc foot python3-gi gir1.2-gtk-4.0 gir1.2-webkit-6.0 gir1.2-nm-1.0 fonts-dejavu-core dbus-user-session

install -m 755 "$TAURUS_SRC/shell/taurus-shell" /usr/bin/taurus-shell
install -m 755 taurus-session /usr/bin/taurus-session
install -d /usr/lib/taurus
install -m 755 enable-login /usr/lib/taurus/enable-login
install -d /usr/share/taurus/labwc /usr/local/share/fonts/taurus
# Panels cannot load files, so they use the desktop's font from the system.
install -m 644 "$TAURUS_SRC"/shell/ui/fonts/* /usr/local/share/fonts/taurus/
install -m 644 rc.xml /usr/share/taurus/labwc/rc.xml

if [ -n "$TAURUS_IMAGE" ]; then
  install -m 644 taurus-first-login.service /etc/systemd/system/taurus-first-login.service
  # Debian enables greetd on installation; it must wait until there is someone to log in.
  systemctl disable greetd.service
  systemctl enable taurus-first-login.service
else
  /usr/lib/taurus/enable-login "$TAURUS_USER"
fi
