# Architecture

    Desktop           taurus-shell, panels in sandboxes
    ---- versioned local API, /v1 ----
    taurusd             checks every request, applies risk rules, runs capabilities
    taurus-helper       runs approved actions, by name only
    ---- private sockets ----
    taurus-home         plugs and lights; reaches the home network only
    taurus-ai           downloads models, runs the engine, answers chats
    llama-server      the model itself; reachable only by taurus-ai
    Linux             scheduling, memory, drivers, isolation

## Rules

1. The kernel decides and AI advises. If every AI part stops, the system still works.
2. AI and panels act only through capabilities: named operations with typed arguments. No shell commands.
3. A capability declares its risk. `read` runs. `change` and `irreversible` wait for a person to approve that exact action, once, within 5 minutes.
4. A broken extension is reported and skipped. It cannot stop startup.
5. Unknown readings are shown as unknown, never as zero.

## Security boundaries

`taurusd` runs as its own user, listens only on the loopback address, and systemd gives it a read-only system and no external network. It checks Host and Origin, so websites cannot reach it. Panels have no network and can request only what their manifest lists.

Not protected: any program already running as the logged-in user can call the API, and so could approve an action. Extension programs can run as that user or as root, so install only extensions you trust.

## Protection

- **Firewall** (`15-protection`): nothing on the network can open a connection to this device, except SSH if the person switches it on. Smart devices answer a call sent to everyone, which the kernel cannot match to a request, so their ports are listed in `firewall.nft`. A new kind of smart device may need its port added there. To open a port, see the top of that file.
- **Security fixes** from Debian install by themselves, once a day at low priority. Everything else, including the Raspberry Pi kernel, waits for `sudo apt update && sudo apt full-upgrade`. The device never restarts by itself.
- **Memory limits** need `cgroup_enable=memory`: the Pi 5's device tree switches them off, and systemd then ignores every `MemoryMax` without a word. The System screen checks this.
- **When memory runs short**, `systemd-oomd` stops the AI service before the device crawls to a halt. It may stop nothing else. The model is then not loaded again until the person starts one.
- **Hangs**: the Pi's hardware watchdog restarts a frozen device, and systemd restarts `taurusd` if it stops answering its own requests for two minutes.
- **Services** may use only ordinary system calls, cannot make namespaces or set-user-id files, and cannot change the clock or read the kernel log. The AI engine is built with stack protection, because it reads files from the internet.

Not done: secure boot, disk encryption, a screen lock and backups.

## How an action happens

1. The model picks one capability and its arguments. `taurus-ai` can only pass that suggestion on; it cannot reach the API.
2. `taurusd` checks the name and arguments against the manifest and holds the request. The desktop shows the manifest's own title and the exact arguments, never the model's wording.
3. Only a login account, identified by the kernel, can approve. Other services are refused.
4. The action is written to the activity log first. If it cannot be recorded, it does not run.
5. `taurus-helper` checks everything again and runs the program without a shell. It returns the arguments that would undo it.
6. The desktop reports the outcome itself. The model sees it only as a function result.

Pressing a control, such as the Wi-Fi switch, is itself the approval, so it is not asked twice. Restart, shut down and forgetting a connection still ask. All of them are logged, without passwords.

Hostile text, such as a file name containing instructions, can at worst cause a wrong suggestion. It cannot approve one. The AI can look things up without asking; each look is listed in Activity.

Small models do make mistakes: they may suggest the wrong action or describe a result badly. A "Checked" line marks answers that used a real reading.

## AI service

- `taurus-ai` is the only part of Taurus OS that uses the internet, and only to download models listed in a catalog over HTTPS. Each file must match its catalog checksum before it can be used.
- Chats stay on the device and are not saved. Closing or reloading the desktop clears them.
- Only models marked `actions` in the catalog are offered capabilities. In our tests the 0.5B model chose wrongly too often, so it is chat only.
- The engine is a separate process, so a crash ends one reply, not the desktop. The model in use restarts with the system.
- Plain orders skip the model entirely, and agents get shorter instructions than Chat, which the engine reuses between steps: reading text is the largest cost. While the AI works, the moving picture draws at most 8 times a second.
- AI gets a smaller share of a busy processor and gives way to everything else. A hard limit was not used, as it only makes agents slower. It has at most 3 GB of memory and is stopped first if memory runs out.

## Agents

An agent is a name, a job and a list of allowed actions, stored by the AI service in `/var/lib/taurus-ai/agents.json`. All agents are the same loaded model with different instructions, so they work one after another and need no extra memory.

- The person is in charge. The master agent only proposes a plan, which the person edits and starts. It cannot act by itself.
- While planning, a grammar limits the model to repeating the request word for word and naming an agent after each part. Left to write tasks itself, the 1.5B model dropped parts of a request and added work nobody asked for.
- An agent's action list can only narrow what the AI may do. Its suggestions go through the same steps as any other: `taurusd` checks them, a change waits for approval, and Activity names the agent (`agent:<id>`).
- A step that is refused or fails stops the plan until the person chooses to retry, skip or stop. Pause takes effect before the next model reply or action.
- The closing report is written by the desktop. A model-written one described a refused step as done.
- Plans run in the desktop page and are not saved. Agents do not run on a schedule.

## Sound

PipeWire and WirePlumber run in the person's own session. The `org.taurus.sound` extension runs as that person through `taurus-helper`, which sets `XDG_RUNTIME_DIR` so it can reach them. Microphone tests are recorded in memory and deleted at once. The AI may change the volume and mute the speaker, but has no access to the microphone.

## Voice

`taurus-voice` is started by the desktop in the person's own session and uses whichever microphone and speaker PipeWire has chosen. It has no network port: it exchanges lines of JSON with `taurus-shell`, which passes them to the main page through a separate script world. Panels cannot reach it.

- Listening has two stages. A small, eager model notices something like the name; the speech recogniser then has to read the name at the start of the sentence. With 15 synthetic voices the name was accepted about 9 times in 10, and none of 225 similar-sounding sentences got through. The name alone, without "Hey", is missed most often.
- The name can be changed in the sound menu. eSpeak NG turns its spelling into sounds, the wake model gets three spellings of them (people say vowels without stress differently), and what the recogniser wrote is compared with the name by sound. Short names need "Hey" or "Hi". In a test with 12 synthetic voices, "Hey" and the name was heard 8 to 12 times out of 12 for eight names and 4 times for "Iron Man"; 1,512 other sentences caused no false wake-up.
- It speaks with Kokoro, which is natural but slow: speech takes about as long to make as to play. Short replies are kept in memory after the first time. The warrior is an original character: a Kokoro voice made lower and rougher in `gruff`.
- In a quiet room the wake model rests too. Sound is kept in memory only until it is understood.
- It does not listen while it speaks, so it cannot be interrupted by voice; the microphone button stops it.
- Plain orders are matched by `shell/ui/commands.js`, without AI. If a name fits several devices it asks. They come from the person, so they count as pressing the matching control: they run at once, are logged, and can be undone. Anyone in the room can give them, so nothing irreversible is among them.
- Anything else goes to the AI. Its suggested changes are read out and can be approved with "yes". What cannot be undone must be confirmed on the screen.
- While a Bluetooth headset's microphone is in use, the headset plays at phone-call quality. This is how Bluetooth works. Switching the wake word off restores full quality; the microphone button still works.
- In a test of 150 plain orders with synthetic voices, the larger Moonshine model led to the right action about 9 times in 10 and never to a wrong one; the smallest model was clearly worse. When a device name is not clear, Taurus asks “Did you mean …?” before acting.
- The voice models take about 500 to 600 MB of memory while the desktop runs.

## Smart home

`taurus-home` starts when first needed and ends after five idle minutes, unless it runs a Zigbee network, which has to stay up. systemd limits it to private network addresses, so it reaches neither the internet nor other services on this device. Devices are controlled directly, without their makers' clouds. Tapo and newer Kasa devices check the TP-Link account they were set up with; it is stored in `/var/lib/taurus-home`, readable only by that service. Devices that were found but cannot be used yet are listed with the reason. A found device is only used once the person connects it. The AI may look for devices and see the list, but cannot connect or switch them itself.

Tuya devices need a key that only Tuya hands out. `taurus-home-keys` is a separate program for that one request: it can reach the internet, but sees no saved data and ends afterwards. The Tuya account is not kept, only the keys. Zigbee goes through a USB radio, the only kind of device file the service may open.

"Find the devices around me" does not use the model. `shell/ui/commands.js` recognises it, `around.js` sends the Smart home and Network agents out together, and the answer takes as long as the search, about ten seconds.

## Wi-Fi, Bluetooth and the clock

- The clock is the system clock, which Raspberry Pi OS sets from the internet. The time zone comes from the country the user picks, using tables on the device; no location service is contacted.
- Raspberry Pi OS blocks Wi-Fi until a country is chosen, so the Wi-Fi panel asks for it first. `taurus-country@.service` applies it, because the helper may not change boot files or radio settings.
- Bluetooth pairing uses the method without codes. Devices that insist on one cannot be paired from the desktop yet. Speakers and headphones need the sound system below to be running: it is what tells Bluetooth that this device can play to them.

## Desktop look

- Amber marks the person and the controls; ice blue marks the AI. Keep other colours out of those roles.
- `shell/ui/core.js` draws the AI core. It measures what each frame really costs, painting included, and draws less often when that is high or nobody is using the device. It stops when out of view. Animations can be switched off in the clock panel, and the system's reduced-motion setting is respected.
- Everything painted costs time on a Pi: write to the page only when a value changes (`put`, `attr`, `flag` in `app.js`), and avoid transitions on values that change every second, blurred shadows and changing SVG.

## Designed for an SD card

- Swap uses compressed RAM, never the card. Heavy memory overuse therefore ends programs rather than wearing the card.
- Live readings stay in RAM. Logs are capped at 64 MB and written about every 5 minutes, so a power cut can lose the most recent ones.
- Reading is slow (roughly 90 MB/s at best), so a 1 GB model needs over 10 seconds to load. One model stays loaded and is shared, downloads resume, and each file is verified once.

## Known constraints

- The standard Pi kernel configuration (`rpi-6.18.y`, checked 2026-12-24) does not enable `sched_ext`. AI-guided scheduling needs our own kernel build; cgroup weights are the option without one.
- Memory-pressure tracking and memory limits are off by default there; the `20-boot` module turns them on. The emulator uses Debian's kernel, where both work, so check them on a real Pi.
- Published Pi 5 benchmarks show text generation peaking at 2 threads. The engine uses 2 for generation, leaving 2 cores for the desktop, and 4 for reading the prompt.

## Where change is expected

| To change | Touch |
|---|---|
| Add a feature or panel | an extension |
| Add an OS package or setting | an `os/modules` directory |
| Swap the desktop | `shell`; it uses only the public API |
| Break the API | add `/v2` beside `/v1` |
