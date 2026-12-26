# Smart home: finds and switches plugs and lights on the home network, without any cloud.
. "$TAURUS_SRC/os/fetch.sh"
apt-get update
apt-get install -y --no-install-recommends python3-aiohttp python3-cryptography python3-asyncclick python3-click python3-zeroconf curl ca-certificates

get=$(mktemp -d /var/tmp/taurus-home.XXXXXX)
trap 'rm -rf "$get"' EXIT
from=https://files.pythonhosted.org/packages
# python-kasa is GPL-3.0-or-later, pywizlight MIT, mashumaro Apache-2.0, typing_extensions PSF.
fetch d34586842ccd82b90ec88539027f8e42c0c1a04c51b811d8493298af4385c2e1 $from/2a/84/61c811fb8a3723e7661bcd828d8fc7d06bb526b17d143787b462a457f856/python_kasa-0.13.0-py3-none-any.whl "$get"
fetch 0b8fe18d7b6f1be1b151a9bad381a49244809084c011c6fc9f250a6d3c05f45a $from/57/9c/0c8d0f2f5c94ea4f61958c5b06268c6339ec6b5c70e70664f51594455452/pywizlight-0.6.7-py3-none-any.whl "$get"
fetch a671279ce93119d41c54adcd767753ae68adb32b9473de2f9d5d1720d2376231 $from/4e/eb/2c5e2b0df54c9c979d45bfa4820687ab24797fe1ad42d4fdfc0c8ece59f1/mashumaro-3.23-py3-none-any.whl "$get"
fetch 481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8 $from/49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl "$get"
unpack_wheels "$get" /usr/lib/taurus/home

getent passwd taurus-home >/dev/null || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin taurus-home
install -m 755 "$TAURUS_SRC/home/taurus-home" /usr/bin/taurus-home
install -m 644 taurus-home.service taurus-home.socket /etc/systemd/system/
# Lets the core service, and nothing else, reach it.
install -d /etc/systemd/system/taurusd.service.d
printf '[Service]\nSupplementaryGroups=taurus-home\n' > /etc/systemd/system/taurusd.service.d/home.conf
systemctl daemon-reload
systemctl enable taurus-home.socket
systemctl stop taurus-home.service
systemctl restart taurus-home.socket taurusd.service
