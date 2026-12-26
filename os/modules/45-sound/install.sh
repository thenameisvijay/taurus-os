# Sound: PipeWire plays and records, WirePlumber picks devices, including Bluetooth ones.
apt-get update
apt-get install -y --no-install-recommends \
  pipewire pipewire-bin pipewire-pulse pipewire-alsa wireplumber libspa-0.2-bluetooth rtkit
# They run inside the person's own session, so another account cannot listen in.
systemctl --global enable pipewire.socket pipewire-pulse.socket wireplumber.service
