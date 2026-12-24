# Extending AIOS

An extension is a directory whose name matches its id. Put it in `/etc/aios/extensions/`, then run `sudo systemctl restart aiosd`. An extension there replaces a bundled one with the same id. To turn one off, add its id to `disabled_extensions` in `/etc/aios/aios.json`.

`extensions/org.aios.storage-health` is a complete example.

    com.example.greeter/
      extension.json
      bin/greet
      ui/index.html

```json
{
  "api": "aios.extension/v1",
  "id": "com.example.greeter",
  "name": "Greeter",
  "version": "1.0.0",
  "capabilities": [{
    "name": "greeter.greet",
    "description": "Greet someone by name.",
    "risk": "read",
    "args": { "who": { "type": "string", "max_length": 40 } },
    "exec": ["bin/greet", "{who}"]
  }],
  "panels": [{ "id": "greeter", "title": "Greeter", "entry": "index.html", "uses": ["greeter.greet"] }]
}
```

## Capabilities

- `risk`: `read` (observes), `change` (can be undone) or `irreversible`. Declare it honestly. Only `read` runs today.
- `args` types: `string` (`max_length`, `one_of`), `integer` (`min`, `max`), `boolean`. All are required.
- `exec` runs without a shell. `{who}` must be a whole item. Strings starting with `-` are refused.
- Print JSON or text, up to 256 KB. `timeout_ms` defaults to 5000.
- Write `description` for the AI: from step 3 it will use it to choose capabilities.

## Panels

A panel is one HTML file with its CSS and JavaScript inline. It has no network and cannot load other files. To call a capability listed in `uses`:

```js
addEventListener('message', (e) => {
  if (e.source === parent) console.log(e.data.result ?? e.data.error);
});
parent.postMessage({ id: 1, capability: 'greeter.greet', args: { who: 'Ada' } }, '*');
```

Test with `python3 dev/simulate.py path/to/your/extensions`.

## AI models

Add models in GGUF format in `/etc/aios/models.json`, then run `sudo systemctl restart aios-ai`:

```json
{ "models": [{
  "id": "my-model", "name": "My model", "summary": "What it is good at.", "license": "MIT",
  "url": "https://example.com/my-model-q4_0.gguf",
  "sha256": "64 hexadecimal digits"
}] }
```

For speed on a Pi 5, prefer the `Q4_0` format. A model needs roughly its file size plus 0.5 GB of free memory.

## OS modules

Create `os/modules/50-name/install.sh`. It runs as root in number order with `AIOS_SRC` and `AIOS_USER` set, and must be safe to run twice.
