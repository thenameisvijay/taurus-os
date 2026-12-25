# Keeps routine writes off the SD card.
install -d /etc/rpi/swap.conf.d /etc/systemd/journald.conf.d
# Swap only to compressed RAM, never to the card.
cat > /etc/rpi/swap.conf.d/90-taurus.conf <<'C'
[Main]
Mechanism=zram
C
# Logs survive a restart, but are written in batches and capped. Errors at "critical"
# or worse are still written at once.
cat > /etc/systemd/journald.conf.d/90-taurus.conf <<'C'
[Journal]
SystemMaxUse=64M
SyncIntervalSec=5min
C
