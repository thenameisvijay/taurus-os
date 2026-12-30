# Boot options and branding.
cmdline=/boot/firmware/cmdline.txt
config=/boot/firmware/config.txt
[ -f "$cmdline" ] && [ -f "$config" ] || { echo "boot files not found in /boot/firmware" >&2; exit 1; }

# The Pi ships with memory-pressure tracking and memory limits switched off. Without the second,
# every MemoryMax in Taurus OS is silently ignored: its device tree says cgroup_disable=memory.
for option in psi=1 cgroup_enable=memory; do
  grep -qwF "$option" "$cmdline" && continue
  [ -f "$cmdline.before-taurus" ] || cp "$cmdline" "$cmdline.before-taurus"
  # This file must stay a single line.
  printf '%s %s\n' "$(head -n1 "$cmdline")" "$option" > "$cmdline.new"
  mv "$cmdline.new" "$cmdline"
done
if ! grep -q '^# Taurus OS$' "$config"; then
  cp "$config" "$config.before-taurus"
  printf '\n[all]\n# Taurus OS\ndisable_splash=1\n' >> "$config"
fi
printf 'Taurus OS \\n \\l\n\n' > /etc/issue
printf '\nTaurus OS. System status: systemctl status taurusd\n\n' > /etc/motd
