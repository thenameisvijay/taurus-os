# Architecture

    Desktop           aios-shell, panels in sandboxes
    ---- versioned local API, /v1 ----
    aiosd             checks every request, applies risk rules, runs capabilities
    ---- private socket ----
    aios-ai           downloads models, runs the engine, answers chats
    llama-server      the model itself; reachable only by aios-ai
    Linux             scheduling, memory, drivers, isolation

## Rules

1. The kernel decides and AI advises. If every AI part stops, the system still works.
2. AI and panels act only through capabilities: named operations with typed arguments. No shell commands.
3. A capability declares its risk. `read` runs. `change` and `irreversible` are refused until approval and undo exist (step 3).
4. A broken extension is reported and skipped. It cannot stop startup.
5. Unknown readings are shown as unknown, never as zero.

## Security boundaries

`aiosd` runs as its own user, listens only on the loopback address, and systemd gives it a read-only system and no external network. It checks Host and Origin, so websites cannot reach it. Panels have no network and can request only what their manifest lists.

Not protected: any program already running as the logged-in user can call the API. Extension programs run as the `aiosd` user, so install only extensions you trust.

## AI service

- `aios-ai` is the only part of AIOS that uses the internet, and only to download models listed in a catalog over HTTPS. Each file must match its catalog checksum before it can be used.
- Chats stay on the device and are not saved. Closing or reloading the desktop clears them.
- Chat has no access to capabilities. Connecting the two safely is step 3.
- The engine is a separate process, so a crash ends one reply, not the desktop. The model in use restarts with the system.
- AI gets a smaller share of a busy processor, at most 3 GB of memory, and is stopped first if memory runs out.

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
