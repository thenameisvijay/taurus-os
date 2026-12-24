# Boot options and branding.
cmdline=/boot/firmware/cmdline.txt
config=/boot/firmware/config.txt
[ -f "$cmdline" ] && [ -f "$config" ] || { echo "boot files not found in /boot/firmware" >&2; exit 1; }

# The Pi kernel ships with memory-pressure tracking switched off; AIOS relies on it.
if ! grep -qw 'psi=1' "$cmdline"; then
  cp "$cmdline" "$cmdline.before-aios"
  # This file must stay a single line.
  printf '%s psi=1\n' "$(head -n1 "$cmdline")" > "$cmdline.new"
  mv "$cmdline.new" "$cmdline"
fi
if ! grep -q '^# AIOS$' "$config"; then
  cp "$config" "$config.before-aios"
  printf '\n[all]\n# AIOS\ndisable_splash=1\n' >> "$config"
fi
printf 'AIOS \\n \\l\n\n' > /etc/issue
printf '\nAIOS. System status: systemctl status aiosd\n\n' > /etc/motd
