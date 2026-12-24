# The graphical session: greetd logs in, labwc manages windows, aios-shell is the desktop.
apt-get update
apt-get install -y --no-install-recommends \
  greetd labwc foot python3-gi gir1.2-gtk-4.0 gir1.2-webkit-6.0 fonts-inter fonts-dejavu-core dbus-user-session

install -m 755 "$AIOS_SRC/shell/aios-shell" /usr/bin/aios-shell
install -m 755 aios-session /usr/bin/aios-session
install -d /usr/lib/aios
install -m 755 enable-login /usr/lib/aios/enable-login
install -d /usr/share/aios/labwc
install -m 644 rc.xml /usr/share/aios/labwc/rc.xml

if [ -n "$AIOS_IMAGE" ]; then
  install -m 644 aios-first-login.service /etc/systemd/system/aios-first-login.service
  # Debian enables greetd on installation; it must wait until there is someone to log in.
  systemctl disable greetd.service
  systemctl enable aios-first-login.service
else
  /usr/lib/aios/enable-login "$AIOS_USER"
fi
