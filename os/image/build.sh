#!/bin/bash
# Runs inside the container started by build-image.sh.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
img=/work/taurus.img
root=/mnt/root
extra_mb=1500   # room for the desktop; the card's free space is added on first boot

echo "==> build tools"
apt-get update -qq
apt-get install -y -qq --no-install-recommends xz-utils fdisk e2fsprogs dosfstools >/dev/null

echo "==> unpack and enlarge"
xz -dc /base.img.xz > "$img"
truncate -s "+${extra_mb}M" "$img"
echo ',+' | sfdisk -q -N 2 --no-reread "$img"
part() { sfdisk -J "$img" | tr -d ' \n' | grep -o '"start":[0-9]*,"size":[0-9]*' | sed -n "$1p" | tr -dc '0-9,\n'; }
IFS=, read -r bs bn < <(part 1); IFS=, read -r rs rn < <(part 2)

cleanup() {
  set +e
  umount -R "$root" 2>/dev/null
  [ -z "${boot_dev:-}" ] || losetup -d "$boot_dev"
  [ -z "${root_dev:-}" ] || losetup -d "$root_dev"
}
trap cleanup EXIT
boot_dev=$(losetup -f --show -o $((bs * 512)) --sizelimit $((bn * 512)) "$img")
root_dev=$(losetup -f --show -o $((rs * 512)) --sizelimit $((rn * 512)) "$img")
e2fsck -fp "$root_dev" || [ $? -le 1 ]
resize2fs "$root_dev"
mkdir -p "$root"
mount "$root_dev" "$root"
mount "$boot_dev" "$root/boot/firmware"

echo "==> install Taurus OS"
mount --bind /dev "$root/dev"; mount --bind /dev/pts "$root/dev/pts"
mount -t proc proc "$root/proc"; mount -t sysfs -o ro sysfs "$root/sys"
mount -t tmpfs tmpfs "$root/run"; mount -t tmpfs tmpfs "$root/tmp"
cp -p "$root/etc/resolv.conf" /work/resolv.conf
cp -p "$root/etc/machine-id" /work/machine-id
cat /etc/resolv.conf > "$root/etc/resolv.conf"
# Stops packages from starting services inside the build.
printf '#!/bin/sh\nexit 101\n' > "$root/usr/sbin/policy-rc.d"; chmod +x "$root/usr/sbin/policy-rc.d"
mkdir "$root/tmp/taurus"
tar -C /src --exclude=target --exclude=./releases --exclude=./downloads --exclude=./build --exclude=./.git -cf - . | tar -C "$root/tmp/taurus" -xf -
cp -r /work/prebuilt/arm64 "$root/tmp/prebuilt"
chroot "$root" env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 \
  TAURUS_IMAGE=1 TAURUS_PREBUILT=/tmp/prebuilt bash /tmp/taurus/os/install.sh

echo "==> clean up"
chroot "$root" apt-get clean
rm -rf "$root"/var/lib/apt/lists/* "$root"/var/log/*.log "$root/usr/sbin/policy-rc.d"
cp -p /work/resolv.conf "$root/etc/resolv.conf"
cp -p /work/machine-id "$root/etc/machine-id"   # must stay unset so first-boot steps run
df -h "$root"
umount -R "$root"
e2fsck -fp "$root_dev" || [ $? -le 1 ]
losetup -d "$root_dev"; losetup -d "$boot_dev"; root_dev=; boot_dev=

echo "==> compress"
name="taurus-0.3.0-rpi5"
xz -T0 -3 -c "$img" > "/out/$name.img.xz"
(cd /out && sha256sum "$name.img.xz" > "$name.img.xz.sha256")
ls -lh /out
