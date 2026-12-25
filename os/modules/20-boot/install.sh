# Boot options and branding.
cmdline=/boot/firmware/cmdline.txt
config=/boot/firmware/config.txt
[ -f "$cmdline" ] && [ -f "$config" ] || { echo "boot files not found in /boot/firmware" >&2; exit 1; }

# The Pi kernel ships with memory-pressure tracking switched off; Taurus OS relies on it.
if ! grep -qw 'psi=1' "$cmdline"; then
  cp "$cmdline" "$cmdline.before-taurus"
  # This file must stay a single line.
  printf '%s psi=1\n' "$(head -n1 "$cmdline")" > "$cmdline.new"
  mv "$cmdline.new" "$cmdline"
fi
if ! grep -q '^# Taurus OS$' "$config"; then
  cp "$config" "$config.before-taurus"
  printf '\n[all]\n# Taurus OS\ndisable_splash=1\n' >> "$config"
fi
printf 'Taurus OS \\n \\l\n\n' > /etc/issue
printf '\nTaurus OS. System status: systemctl status taurusd\n\n' > /etc/motd
