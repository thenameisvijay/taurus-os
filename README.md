# AIOS

An AI-first operating system for the Raspberry Pi 5 (4 GB), built on Linux.

**Status: step 2 of 6.** Desktop, extension system, model manager and private on-device chat. The AI cannot see or change the system yet; that is step 3. Tested in an emulated ARM computer, not yet on a real Pi 5.

## Try it on a Mac or PC

    python3 dev/simulate.py

Then open http://127.0.0.1:7070. Readings are simulated and labelled as such.

The simulator does not include the AI service.

## Install on a Raspberry Pi 5

### With an SD card image

This repository does not include an image. [Build one](#build-the-image) first.

1. In Raspberry Pi Imager, choose your Pi, then **Use custom** and select `releases/aios-0.2.0-rpi5.img.xz`. Writing it erases the card.
2. Start the Pi with a screen and keyboard. The first start asks for a keyboard layout, user name and password, then opens the desktop.
3. For Wi-Fi, open Terminal and run `sudo raspi-config` to set your Wi-Fi country, then `sudo nmtui` to connect.
4. Open Models, download one, and press Start. Then open Chat.

### On an existing Raspberry Pi OS Lite (64-bit) card

    sudo ./os/install.sh
    sudo reboot

Run it again at any time to update. The first run compiles the AI engine on the Pi, which is slow. To run one part: `sudo ./os/install.sh 30-core`.

## Build the image

    ./os/build-image.sh downloads/2026-12-24-raspios-trixie-arm64-lite.img.xz releases

Download that Raspberry Pi OS Lite (64-bit) release from [raspberrypi.com](https://www.raspberrypi.com/software/operating-systems/) into `downloads` first; the script checks it is the expected file. Needs Docker and about 12 GB of free space.

## Tests

    cargo test --manifest-path core/aiosd/Cargo.toml
    python3 -m unittest discover -s ai

## Layout

| Path | Contents |
|---|---|
| `core/aiosd` | System service (Rust) |
| `ai` | AI service and model catalog (Python) |
| `shell` | Desktop |
| `extensions` | Bundled extensions |
| `os` | Installer, one directory per OS module |
| `config` | Default settings |
| `docs` | Architecture and extension guides |
| `dev` | Simulator |
| `releases` | Finished SD card images |
| `downloads` | The official Raspberry Pi OS image that AIOS is built from |
| `build` | Compiled programs and logs; safe to delete |

`releases`, `downloads` and `build` are large, so they are not in this repository. Skip them when copying AIOS to a Pi.

See [architecture](docs/ARCHITECTURE.md) and [how to extend AIOS](docs/EXTENDING.md).

## Licence

AIOS is released under the [MIT licence](LICENSE). It builds on software with its own licences, including Raspberry Pi OS, Linux, Debian packages and [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT). AI models are downloaded separately under the licence shown for each. If you share an image you built, you take on the duties of those licences.

AIOS is an independent project and is not affiliated with Raspberry Pi Ltd.
