# Extending Taurus OS

An extension is a directory whose name matches its id. Put it in `/etc/taurus/extensions/`, then run `sudo systemctl restart taurus-helper taurusd`. An extension there replaces a bundled one with the same id. To turn one off, add its id to `disabled_extensions` in `/etc/taurus/taurus.json`.

`extensions/org.taurus.storage-health` is a complete example.

    com.example.greeter/
      extension.json
      bin/greet
      ui/index.html

```json
{
  "api": "taurus.extension/v1",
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

- `risk`: `read` (observes), `change` (can be undone) or `irreversible`. Declare it honestly. `read` runs at once; the others wait for the user to approve.
- `title`: shown when asking for approval. Required unless `risk` is `read`.
- `undo`: required for `change`. Names the capability, in the same extension, that reverses it. To make an undo possible, print `{"message": "What was done.", "undo": {arguments for that capability}}`.
- `runs_as`: `service` (default, cannot change anything), `user` (the desktop user, for their files) or `system` (root, without network or most special powers).
- `ai`: set to `false` to keep the AI from suggesting it. Otherwise it also appears, by its `title`, in the list of things an agent may use.
- For a password, add `"secret": true` to a string argument and set `ai` to `false`. The program reads it as JSON from its standard input. It is never logged or shown. Never print it, not even inside `undo`.
- To explain a failure, print `{"error": "Reason in plain words."}` and exit with a non-zero status.
- `args` types: `string` (`max_length`, `one_of`), `integer` (`min`, `max`), `boolean`. All are required.
- `exec` runs without a shell. `{who}` must be a whole item. Strings starting with `-` are refused.
- Print JSON or text, up to 256 KB. `timeout_ms` defaults to 5000.
- Write `description` for the AI, which uses it to choose capabilities. Give arguments a `description` too. A yes/no argument named `on` is shown as a switch.
- Every AI-visible capability makes the first reply slower and wrong choices likelier. Prefer few and clear ones, and try real requests after adding one.

## Panels

A panel is one HTML file with its CSS and JavaScript inline. It has no network and cannot load other files. To call a capability listed in `uses`:

```js
addEventListener('message', (e) => {
  if (e.source === parent) console.log(e.data.result ?? e.data.error);
});
parent.postMessage({ id: 1, capability: 'greeter.greet', args: { who: 'Ada' } }, '*');
```

`"icon"` is optional and names a symbol in `shell/ui/index.html` without its `i-`, such as `storage` or `system`.

Test with `python3 dev/simulate.py path/to/your/extensions`.

## AI models

Add models in GGUF format in `/etc/taurus/models.json`, then run `sudo systemctl restart taurus-ai`:

```json
{ "models": [{
  "id": "my-model", "name": "My model", "summary": "What it is good at.", "license": "MIT",
  "url": "https://example.com/my-model-q4_0.gguf",
  "sha256": "64 hexadecimal digits"
}] }
```

Add `"actions": true` to let a model suggest actions, after checking that it chooses well. For speed on a Pi 5, prefer the `Q4_0` format. A model needs roughly its file size plus 0.5 GB of free memory.

## OS modules

Create `os/modules/50-name/install.sh`. It runs as root in number order with `TAURUS_SRC` and `TAURUS_USER` set, and must be safe to run twice.
