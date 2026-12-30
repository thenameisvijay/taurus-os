'use strict';
const $ = (id) => document.getElementById(id);
const get = async (path) => {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
};

// Writing the same text again still makes the browser lay out and paint, so only real changes are written.
const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };
const flag = (el, name, on) => { if (el[name] !== on) el[name] = on; };   // hidden, disabled
const attr = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };

let info = null;
let message = '';

// A canvas, because changing an SVG ring makes the browser repaint far more than the ring.
function ring(canvas, percent, colour) {
  const look = `${percent} ${colour}`;
  if (canvas.dataset.look === look) return;
  canvas.dataset.look = look;
  const c = canvas.getContext('2d'), arc = (share, style) => {
    c.strokeStyle = style;
    c.beginPath();
    c.arc(47, 47, 42, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share);
    c.stroke();
  };
  c.clearRect(0, 0, 94, 94);
  c.lineWidth = 6;
  arc(1, '#352c41');
  if (percent) arc(percent / 100, colour);
}

function reading(id, value, note, series, max, high) {
  const el = $(id);
  put(el.querySelector('.value'), value ?? '–');
  put(el.querySelector('.note'), note);
  const now = series.at(-1);
  ring(el.querySelector('canvas'), now == null ? 0 : Math.round(Math.min(100, (100 * now) / max)), high ? '#ff6f61' : '#ffb267');
  el.classList.toggle('high', Boolean(high));
  if (!$('dock').matches(':hover, :has(:focus-visible)')) return;   // The graph only shows in the wide sidebar.
  const pts = series.map((v, i) => [120 - (series.length - 1 - i), v]).filter(([, v]) => v != null);
  attr(el.querySelector('polyline'), 'points',
    pts.map(([x, v]) => `${x},${(39 - 38 * Math.min(1, Math.max(0, v / max))).toFixed(1)}`).join(' '));
}

let stats = {};
function showStats({ latest: s, history }) {
  if (!s) return;
  const gb = (kb) => (kb / 1048576).toFixed(1);
  const pct = (n) => (n == null ? null : `${Math.round(n)}%`);
  const ram = (x) => (x.mem_total_kb ? (100 * x.mem_used_kb) / x.mem_total_kb : null);
  reading('cpu', pct(s.cpu_percent), s.uptime_s == null ? '' : `Running for ${duration(s.uptime_s)}`,
    history.map((h) => h.cpu_percent), 100, s.cpu_percent > 90);
  reading('ram', pct(ram(s)), s.mem_total_kb ? `${gb(s.mem_used_kb)} of ${gb(s.mem_total_kb)} GB` : '',
    history.map(ram), 100, ram(s) > 90);
  // The Pi 5 begins to slow itself down at 80 °C.
  const t = s.temp_c;
  reading('temp', t == null ? null : `${Math.round(t)}°`,
    t == null ? 'No reading' : t >= 80 ? 'Slowing down to cool off' : t >= 70 ? 'Warm. Slows down at 80°C' : 'Normal',
    history.map((h) => h.temp_c), 90, t >= 80);
  core.readings({ cpu: s.cpu_percent, ram: ram(s), temp: t });
}

function duration(s) {
  const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

function select(button) {
  document.querySelectorAll('nav [aria-current]').forEach((b) => b.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'true');
}

// Panels run in a sandbox with no access to the API. They ask the desktop by message,
// and the desktop forwards only capabilities the panel's manifest lists in `uses`.
let open = null;
function openPanel(ext, panel, button) {
  select(button);
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.title = panel.title;
  frame.src = `/ext/${ext.id}/${panel.entry}`;
  show('panel');
  open = { frame, panel, ext };
  $('panel').replaceChildren(frame);
}

const views = ['chat', 'models', 'home', 'activity', 'panel'];
function show(view) {
  open = null;
  $('panel').replaceChildren();
  for (const v of views) $(v).hidden = v !== view;
  document.dispatchEvent(new CustomEvent('view', { detail: view }));
}
function openView(name) {
  select($('dock').querySelector(`[data-view=${name}]`));
  show(name);
}

window.addEventListener('message', async (e) => {
  if (!open || e.source !== open.frame.contentWindow) return;
  const { id, capability, args } = e.data ?? {};
  if (typeof capability !== 'string') return;
  const answer = (body) => e.source.postMessage({ id, ...body }, '*');
  if (!open.panel.uses.includes(capability)) {
    answer({ error: { code: 'not_declared', message: `This panel does not declare '${capability}'` } });
    return;
  }
  try {
    const outcome = await perform(capability, args, `panel:${open.ext.id}`, open.ext.name);
    answer(outcome.state === 'done' ? { result: outcome.result ?? outcome.message }
      : { error: { code: outcome.state, message: outcome.message } });
  } catch (error) {
    answer({ error: { code: 'failed', message: error.message } });
  }
});

document.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => openView(b.dataset.view); });

$('terminal').onclick = () => {
  const bridge = window.webkit?.messageHandlers?.taurus;
  if (bridge) bridge.postMessage('terminal');
  else {
    message = 'The terminal opens on the device itself, not in a browser';
    setTimeout(() => { message = ''; }, 5000);
    status(true);
  }
};

function status(online) {
  put($('status'), message || (!online ? 'System service is not responding. Retrying.'
    : info?.simulated ? 'Simulated readings, not a real device' : ''));
}

async function start() {
  info = await get('/v1/info');
  $('device').textContent = [info.device, info.kernel && `Linux ${info.kernel}`, `Taurus OS ${info.version}`].filter(Boolean).join(', ');
  const { extensions, problems } = await get('/v1/extensions');
  $('panels').replaceChildren(...extensions.flatMap((ext) => ext.panels.map((panel) => {
    const b = document.createElement('button');
    b.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-panel"/></svg><span class="label"></span>';
    if (panel.icon && $(`i-${panel.icon}`)) b.querySelector('use').setAttribute('href', `#i-${panel.icon}`);
    b.lastChild.textContent = panel.title;
    b.onclick = () => openPanel(ext, panel, b);
    return b;
  })));
  $('problems').hidden = !problems.length;
  $('problems').textContent = problems.map((p) => `Extension not loaded: ${p.path}. ${p.error}`).join('\n');
}

let lastUse = performance.now();
for (const e of ['pointermove', 'keydown']) addEventListener(e, () => { lastUse = performance.now(); });
async function tick() {
  let online = true;
  try {
    if (!info) await start();
    stats = await get('/v1/stats');
    showStats(stats);
    showClock(stats);
  } catch {
    online = false;
    info = null;
  }
  status(online);
  // Once a second while someone is there, less often when left alone.
  setTimeout(tick, performance.now() - lastUse < 60000 ? 1000 : 3000);
}

// The time zone comes from the system, so a change shows at once.
let system = {};
function localTime(date, options) {
  try {
    return date.toLocaleString([], { ...options, timeZone: system.timezone ?? undefined });
  } catch {
    return date.toLocaleString([], options);   // A zone this browser does not know.
  }
}
function showClock({ timezone, clock_synced }) {
  system = { timezone, clock_synced };
  const now = new Date();
  const text = (options) => localTime(now, options);
  put($('clock'), `${text({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}  ${text({ hour: '2-digit', minute: '2-digit' })}`);
  if (!$('clockpanel').matches(':popover-open')) return;
  put($('longtime'), text({ hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  put($('longdate'), text({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
  put($('synced'), clock_synced ? 'Set from the internet.' : 'Not checked against the internet yet.');
}
for (const e of ['mouseenter', 'focusin']) $('dock').addEventListener(e, () => showStats(stats));
$('clockpanel').addEventListener('toggle', () => showClock(system));
document.addEventListener('DOMContentLoaded', tick);
