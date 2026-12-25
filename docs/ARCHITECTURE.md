# Architecture

    Desktop           taurus-shell, panels in sandboxes
    ---- versioned local API, /v1 ----
    taurusd             checks every request, applies risk rules, runs capabilities
    taurus-helper       runs approved actions, by name only
    ---- private socket ----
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
- AI gets a smaller share of a busy processor, at most 3 GB of memory, and is stopped first if memory runs out.

## Wi-Fi, Bluetooth and the clock

- The clock is the system clock, which Raspberry Pi OS sets from the internet. The time zone comes from the country the user picks, using tables on the device; no location service is contacted.
- Raspberry Pi OS blocks Wi-Fi until a country is chosen, so the Wi-Fi panel asks for it first. `taurus-country@.service` applies it, because the helper may not change boot files or radio settings.
- Bluetooth pairing uses the method without codes. Devices that insist on one cannot be paired from the desktop yet. There is no sound system yet, so headphones and speakers may pair but will not play.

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
- Memory-pressure tracking is off by default there; the `20-boot` module turns it on.
- Published Pi 5 benchmarks show text generation peaking at 2 threads. The engine uses 2 for generation, leaving 2 cores for the desktop, and 4 for reading the prompt.

## Where change is expected

| To change | Touch |
|---|---|
| Add a feature or panel | an extension |
| Add an OS package or setting | an `os/modules` directory |
| Swap the desktop | `shell`; it uses only the public API |
| Break the API | add `/v2` beside `/v1` |
