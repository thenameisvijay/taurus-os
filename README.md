# Taurus OS

An AI-first operating system for the Raspberry Pi 5 (4 GB), built on Linux.

**Status: step 3 of 6.** Desktop, extension system, model manager and private on-device chat. The AI can check the device and suggest actions; every change waits for your approval, most can be undone, and all are listed in Activity. A master agent shares bigger tasks among smaller agents that you create and control. It answers to “Hey Taurus” or a name you choose, and speaks through the connected speaker or headphones. Say “find the devices around me” and its agents look, read the list aloud and connect what you pick. Version 0.3.0 runs on a real Pi 5; 0.5.1, which adds agents, sound, voice, smart home and system protection, has not yet.

## Try it on a Mac or PC

    python3 dev/simulate.py

Then open http://127.0.0.1:7070. Readings are simulated and labelled as such.

The simulator has no real AI: replies are canned. Its Wi-Fi networks and Bluetooth devices are pretend too; the Wi-Fi password is `password`.

## Install on a Raspberry Pi 5

### With an SD card image

This repository does not include an image. [Build one](#build-the-image) first.

1. In Raspberry Pi Imager, choose your Pi, then **Use custom** and select `releases/taurus-0.5.1-rpi5.img.xz`. Writing it erases the card.
2. Start the Pi with a screen and keyboard. The first start asks for a keyboard layout, user name and password, then opens the desktop.
3. Click the Wi-Fi symbol at the top right. The first time, choose your country and time zone; then pick your network.
4. Open Models, download one, and press Start. Then open Chat. Only the 1.5B model can suggest actions; the 0.5B model is chat only.
5. For a task with several parts, use the master agent on the right of Models. Speakers and microphones are under the sound symbol at the top right.
6. Say “Hey Taurus”, then what you want, or press the microphone symbol. English only. The sound menu lets you type your own wake word and choose a speaking voice. Plain orders need no AI model:
   “turn off the living room lamp”, “dim the bedroom light to 30 percent”, “set the volume to 40”, “disconnect my headphones”, “stop”.
7. System shows whether the device is healthy and protected, and what is running. You can end your own programs there.
8. Under Smart home, press **Look for devices**. Kasa, Tapo, Tuya (Smart Life), WiZ, Philips Hue and Shelly are supported; set each up in its maker's app first, on the same network. Tapo needs your TP-Link account and, on newer firmware, Third-Party Compatibility switched on in the Tapo app. Tuya needs its device keys fetched once. Zigbee needs a USB Zigbee radio, and no other hub. Matter is not supported.

### On an existing Raspberry Pi OS Lite (64-bit) card

    sudo ./os/install.sh
    sudo reboot

Run it again at any time to update. The first run compiles the AI engine on the Pi, which is slow. To run one part: `sudo ./os/install.sh 30-core`.

## Build the image

    ./os/build-image.sh downloads/2026-12-24-raspios-trixie-arm64-lite.img.xz releases

Download that Raspberry Pi OS Lite (64-bit) release from [raspberrypi.com](https://www.raspberrypi.com/software/operating-systems/) into `downloads` first; the script checks it is the expected file. Needs Docker and about 12 GB of free space.

## Tests

    cargo test --manifest-path core/taurusd/Cargo.toml
    python3 -m unittest discover -s ai
    python3 -m unittest discover -s extensions/org.taurus.files
    python3 -m unittest discover -s extensions/org.taurus.sound
    python3 -m unittest discover -s extensions/org.taurus.system
    node --test shell/test_commands.js
    python3 -m unittest discover -s voice   # needs numpy
    python3 -m unittest discover -s home    # needs the libraries in os/modules/50-smart-home

## Layout

| Path | Contents |
|---|---|
| `core/taurusd` | System service (Rust) |
| `ai` | AI service and model catalog (Python) |
| `shell` | Desktop |
| `voice` | Wake word, speech recognition and speaking (Python) |
| `home` | Smart home service (Python) |
| `extensions` | Bundled extensions |
| `os` | Installer, one directory per OS module |
| `config` | Default settings |
| `docs` | Architecture and extension guides |
| `dev` | Simulator |
| `releases` | Finished SD card images |
| `downloads` | The official Raspberry Pi OS image that Taurus OS is built from |
| `build` | Compiled programs and logs; safe to delete |

`releases`, `downloads` and `build` are large, so they are not in this repository. Skip them when copying Taurus OS to a Pi.

See [architecture](docs/ARCHITECTURE.md) and [how to extend Taurus OS](docs/EXTENDING.md).

## Licence

Taurus OS is released under the [MIT licence](LICENSE). It builds on software with its own licences, including Raspberry Pi OS, Linux, Debian packages and [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT). The desktop font is [B612](https://github.com/polarsys/b612) under the SIL Open Font License. AI models are downloaded separately under the licence shown for each. Voice uses [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0), the Moonshine recogniser, Silero VAD and the [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) voices (Apache-2.0); pronunciation comes from eSpeak NG (GPL-3.0). Smart home uses [python-kasa](https://github.com/python-kasa/python-kasa) (GPL-3.0) [pywizlight](https://github.com/sbidy/pywizlight) and [tinytuya](https://github.com/jasonacox/tinytuya) (MIT), and for Zigbee [zigpy](https://github.com/zigpy/zigpy), zigpy-znp and bellows (GPL-3.0). If you share an image you built, you take on the duties of those licences.

Taurus OS is an independent project and is not affiliated with Raspberry Pi Ltd.
