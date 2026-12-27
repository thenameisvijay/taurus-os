# Smart home: finds and switches plugs, switches and lights at home, without any cloud.
. "$TAURUS_SRC/os/fetch.sh"
apt-get update
apt-get install -y --no-install-recommends python3-aiohttp python3-cryptography python3-asyncclick python3-click python3-zeroconf python3-ifaddr \
  python3-requests python3-colorama python3-attr python3-frozendict python3-jsonschema python3-voluptuous curl ca-certificates

get=$(mktemp -d /var/tmp/taurus-home.XXXXXX)
trap 'rm -rf "$get"' EXIT
from=https://files.pythonhosted.org/packages
# python-kasa is GPL-3.0-or-later, pywizlight MIT, mashumaro Apache-2.0, typing_extensions PSF.
fetch d34586842ccd82b90ec88539027f8e42c0c1a04c51b811d8493298af4385c2e1 $from/2a/84/61c811fb8a3723e7661bcd828d8fc7d06bb526b17d143787b462a457f856/python_kasa-0.13.0-py3-none-any.whl "$get"
fetch 0b8fe18d7b6f1be1b151a9bad381a49244809084c011c6fc9f250a6d3c05f45a $from/57/9c/0c8d0f2f5c94ea4f61958c5b06268c6339ec6b5c70e70664f51594455452/pywizlight-0.6.7-py3-none-any.whl "$get"
fetch a671279ce93119d41c54adcd767753ae68adb32b9473de2f9d5d1720d2376231 $from/4e/eb/2c5e2b0df54c9c979d45bfa4820687ab24797fe1ad42d4fdfc0c8ece59f1/mashumaro-3.23-py3-none-any.whl "$get"
fetch 481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8 $from/49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl "$get"
# Tuya: tinytuya (MIT). Zigbee: zigpy, zigpy-znp and bellows (GPL-3.0) with serialx (Apache-2.0), aiosqlite and crccheck (MIT).
fetch 2aa495df4363dc3bf7c838a8597a508a88687e13c4b350a8a121c75bdcc2aa4b $from/2a/a1/405e2c2878cbb99cee4bb003bcc01e1f364ad93b06ac26009de176d1de7a/tinytuya-1.22.0-py3-none-any.whl "$get"
fetch dbee965eec8faf2a722defe244d0181cfbb9951896cfa2f838ee2795e7f0fcb0 $from/5e/7b/21974064810d998826019b0019eaf40c15e800129c7e23ff3d793d430332/zigpy-2.5.2-py3-none-any.whl "$get"
fetch 3311a5060ef133834e15b1680ff37e6092539a47edf85a221ae44a975dcde5f1 $from/6e/cc/8c7e6907472fcabf5f4717d92478cc42c75f7252c55ccf008a56f02da177/zigpy_znp-1.1.2-py3-none-any.whl "$get"
fetch 750c7ba12ced017a791eb706804dbf6d393f2f56ea45358a5b13f6de48b60c41 $from/08/e2/64659132d02166fd61883a5f22bc5f521f9a710c79866f6457c773a4a12c/bellows-1.3.0-py3-none-any.whl "$get"
fetch 3361542c5b85a56bf9f3ca45d0d29e92a7c63aaf7c561e2b195c3cd0dfc909b1 $from/4f/bb/e5a6e65340a1a0c97ed088aabed6e24e0bb4abcb40e2bacf0617d43f1ce6/serialx-1.15.1-py3-none-any.whl "$get"
fetch 21c002eb13823fad740196c5a2e9d8e62f6243bd9e7e4a1f87fb5e44ecb4fceb $from/00/b7/e3bf5133d697a08128598c8d0abc5e16377b51465a33756de24fa7dee953/aiosqlite-0.22.1-py3-none-any.whl "$get"
fetch 1680c9a7bb1ca4bec45fa19b8ca64319f10d2ce4eb8b0d25d51cb99a20ca0108 $from/01/b5/68a9054be852e61f31de1be4e8d95802646b93344ce17c2380a1748706fa/crccheck-1.3.1-py3-none-any.whl "$get"
unpack_wheels "$get" /usr/lib/taurus/home

getent passwd taurus-home >/dev/null || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin taurus-home
install -m 755 "$TAURUS_SRC/home/taurus-home" /usr/bin/taurus-home
install -m 644 *.service *.socket /etc/systemd/system/
# Loaded early, so the service's list of allowed devices can name USB radios that are plugged in later.
printf 'usbserial\ncdc_acm\n' > /etc/modules-load.d/taurus-zigbee.conf
modprobe -a usbserial cdc_acm 2>/dev/null || true   # Not possible while an image is being built.
# Lets the core service, and nothing else, reach it.
install -d /etc/systemd/system/taurusd.service.d
printf '[Service]\nSupplementaryGroups=taurus-home\n' > /etc/systemd/system/taurusd.service.d/home.conf
systemctl daemon-reload
systemctl enable taurus-home.socket taurus-home-keys.socket
systemctl stop taurus-home.service
systemctl restart taurus-home.socket taurus-home-keys.socket taurusd.service
