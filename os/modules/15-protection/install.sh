# Protection: a firewall, automatic security fixes, and an early stop when memory runs out.
apt-get update
apt-get install -y --no-install-recommends nftables unattended-upgrades systemd-oomd

# Firewall. In its own table and service, so the system's nftables.conf stays untouched.
install -d /usr/share/taurus /etc/taurus/firewall.d
install -m 644 firewall.nft /usr/share/taurus/firewall.nft
install -m 644 taurus-firewall.service /etc/systemd/system/taurus-firewall.service

# Security fixes install by themselves; everything else waits for the person. Never restarts the device.
cat > /etc/apt/apt.conf.d/52taurus <<'C'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
#clear Unattended-Upgrade::Origins-Pattern;
Unattended-Upgrade::Origins-Pattern { "origin=Debian,codename=${distro_codename}-security,label=Debian-Security"; };
Unattended-Upgrade::Automatic-Reboot "false";
C
for unit in apt-daily apt-daily-upgrade; do
  install -d "/etc/systemd/system/$unit.service.d"
  printf '[Service]\nCPUWeight=20\nIOWeight=20\nNice=15\n' > "/etc/systemd/system/$unit.service.d/taurus.conf"
done

# Debian lets systemd-oomd stop the person's own programs. Here it may only stop the AI, which asks for it.
install -d /etc/systemd/system/user@.service.d /etc/systemd/system/user.slice.d
printf '[Service]\nManagedOOMMemoryPressure=auto\n' > /etc/systemd/system/user@.service.d/taurus.conf
# When memory is short, take it from others before the desktop.
printf '[Slice]\nMemoryLow=512M\n' > /etc/systemd/system/user.slice.d/taurus.conf

# Kernel addresses and messages help an attacker, and only the administrator needs them.
printf 'kernel.dmesg_restrict = 1\nkernel.kptr_restrict = 1\n' > /etc/sysctl.d/90-taurus.conf

systemctl daemon-reload
systemctl enable taurus-firewall.service systemd-oomd.service unattended-upgrades.service apt-daily.timer apt-daily-upgrade.timer
systemctl restart taurus-firewall.service systemd-oomd.service
[ -n "$TAURUS_IMAGE" ] || sysctl -q --system
