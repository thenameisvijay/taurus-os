'use strict';
// The AI core: a live picture of what the AI is doing, with the device's readings as rings.
// Amber is the person and the controls; ice blue is the AI. It draws only what changes,
// slows down when nothing happens, and stops when out of sight, to leave the Pi to its work.

const core = (() => {
  const canvas = $('corecanvas');
  const ctx = canvas.getContext('2d');
  const TAU = Math.PI * 2;
  const ICE = '127,231,220', AMBER = '255,178,103', HOT = '255,111,97', DIM = '169,159,184';
  // How each state looks: colour, turning speed, how restless the surface is, brightness.
  const looks = {
    off: { rgb: DIM, spin: 0.06, stir: 0.02, glow: 0.35, words: 'No model running' },
    loading: { rgb: ICE, spin: 0.5, stir: 0.05, glow: 0.6, words: 'Starting' },
    ready: { rgb: ICE, spin: 0.14, stir: 0.035, glow: 0.95, words: 'Ready' },
    thinking: { rgb: ICE, spin: 1.5, stir: 0.12, glow: 1, words: 'Thinking' },
    answering: { rgb: ICE, spin: 0.5, stir: 0.08, glow: 1, words: 'Answering' },
    asking: { rgb: AMBER, spin: 0.1, stir: 0.03, glow: 1, words: 'Waiting for you' },
    trouble: { rgb: HOT, spin: 0.1, stir: 0.05, glow: 0.8, words: 'Not responding' },
  };
  const RINGS = [['cpu', 'Processor', 100, '%'], ['ram', 'Memory', 100, '%'], ['temp', 'Temperature', 90, '°C']];
  // Points spread evenly over a ball.
  const dots = Array.from({ length: 240 }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / 240, r = Math.sqrt(1 - y * y), a = i * 2.39996;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  });

  let state = 'off', angle = 0, energy = 0, pulse = 0, opening = 0;
  let now = { ...looks.off }, colour = looks.off.rgb.split(',').map(Number);
  const shown = { cpu: 0, ram: 0, temp: 0 }, target = { cpu: null, ram: null, temp: null };
  let lean = [0, 0], leanTo = [0, 0], over = null;
  let cost = 0;   // Typical milliseconds for one frame, drawing and painting.
  const painted = new MessageChannel();   // Its message arrives after the browser has painted.
  let began = 0, painting = false, due = 0;
  let last = 0, timer = null, lastTouch = performance.now();
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let still = calm.matches;
  try { still = still || localStorage.getItem('still') === 'yes'; } catch { /* Not remembered. */ }

  function fit() {
    const size = Math.round(canvas.clientWidth);
    if (size && canvas.width !== size) canvas.width = canvas.height = size;
    return size;
  }

  function draw(dt) {
    const size = fit();
    if (!size) return;
    const c = size / 2, R = c * 0.96, want = looks[state], ease = Math.min(1, dt * 4);
    opening = Math.min(1, opening + dt / 1.2);
    for (const k of ['spin', 'stir', 'glow']) now[k] += (want[k] - now[k]) * ease;
    want.rgb.split(',').forEach((v, i) => { colour[i] += (v - colour[i]) * ease; });
    const rgb = colour.map(Math.round).join(',');
    pulse *= Math.exp(-dt * 5);
    energy += dt * (1 + now.spin * 2);
    angle += dt * now.spin;
    lean = lean.map((v, i) => v + (leanTo[i] - v) * ease);
    ctx.clearRect(0, 0, size, size);

    // Soft light behind the ball.
    const light = ctx.createRadialGradient(c, c, 0, c, c, R * 0.62);
    light.addColorStop(0, `rgba(${rgb},${0.2 * now.glow + 0.16 * pulse})`);
    light.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = light;
    ctx.fillRect(c - R * 0.62, c - R * 0.62, R * 1.24, R * 1.24);

    // The ball. Nearer points are larger and brighter.
    const ball = R * (0.4 + 0.035 * pulse), ca = Math.cos(angle + lean[0]), sa = Math.sin(angle + lean[0]);
    const cb = Math.cos(0.35 + lean[1]), sb = Math.sin(0.35 + lean[1]);
    for (const [x, y, z] of dots) {
      const swell = 1 + now.stir * Math.sin(energy * 2.2 + y * 5 + x * 3) + pulse * 0.08 * Math.sin(z * 9);
      const x1 = x * ca + z * sa, z1 = z * ca - x * sa, y1 = y * cb - z1 * sb, z2 = z1 * cb + y * sb;
      const near = (z2 + 1) / 2, s = (0.8 + near * 1.9) * (size / 420);
      ctx.fillStyle = `rgba(${rgb},${(0.12 + 0.8 * near) * now.glow * opening})`;
      ctx.fillRect(c + x1 * ball * swell - s / 2, c + y1 * ball * swell - s / 2, s, s);
    }

    // A sweep that turns while the AI works.
    ctx.lineCap = 'round';
    const arc = (r, from, to, style, width) => {
      ctx.strokeStyle = style;
      ctx.lineWidth = width * (size / 420);
      ctx.beginPath();
      ctx.arc(c, c, r, from, to);
      ctx.stroke();
    };
    const sweep = 0.35 + 0.9 * Math.min(1, now.spin);
    for (const t of [0, TAU / 2]) arc(R * 0.56, angle * 1.6 + t, angle * 1.6 + t + sweep * opening, `rgba(${rgb},${0.75 * now.glow})`, 2);
    if (state === 'asking') arc(R * 0.56, 0, TAU, `rgba(${AMBER},${0.35 + 0.3 * Math.sin(energy * 4)})`, 2);

    // The readings.
    RINGS.forEach(([id, , max], i) => {
      const r = R * (0.68 + i * 0.105), start = -TAU / 4, span = TAU * 0.75 * opening;
      shown[id] += ((target[id] ?? 0) - shown[id]) * Math.min(1, dt * 3);
      const share = Math.min(1, Math.max(0, shown[id] / max)), hot = id === 'temp' ? shown[id] >= 80 : shown[id] > 90;
      arc(r, start, start + span, `rgba(${DIM},.2)`, over === id ? 7 : 4);
      if (target[id] != null) arc(r, start, start + span * share, `rgba(${hot ? HOT : AMBER},${over && over !== id ? 0.35 : 0.95})`, over === id ? 7 : 4);
    });
    // Tick marks on the outside edge.
    ctx.fillStyle = `rgba(${DIM},.45)`;
    for (let i = 0; i <= 54 * opening; i += 1) {
      const a = -TAU / 4 + (i / 54) * TAU * 0.75, r = R * 0.965, long = i % 9 === 0 ? 0.03 : 0.012;
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate(a);
      ctx.fillRect(r, -0.5, R * long, 1);
      ctx.restore();
    }
  }

  const lively = () => pulse > 0.02 || opening < 1 || !['off', 'ready', 'trouble'].includes(state);
  const visible = () => !document.hidden && !$('chat').hidden;
  function loop(time) {
    timer = null;
    if (!visible()) return;
    const dt = Math.min(0.1, (time - last) / 1000 || 0);
    last = time;
    if (still) {
      opening = 1;
      energy = angle = 0;
      Object.assign(shown, Object.fromEntries(RINGS.map(([id]) => [id, target[id] ?? 0])));
      draw(1);
      return;   // Drawn again only when something changes.
    }
    began = performance.now();
    painting = true;
    draw(dt);
    painted.port2.postMessage(0);
  }
  painted.port1.onmessage = () => {
    painting = false;
    cost += (performance.now() - began - cost) * 0.2;
    if (!timer && visible() && !still) next(pace());
  };
  // Quick while something happens, gentle otherwise, and barely moving once left alone. On a slow or
  // busy device the picture gives way: at most about a third of the page's time, a tenth when idle.
  function pace() {
    const idle = performance.now() - lastTouch, busy = lively() || idle < 1500;
    // While the AI works, the processor is worth more to it than smooth movement is to anyone.
    if (['thinking', 'loading', 'answering'].includes(state)) return Math.max(Math.min(15000, cost * 12), 125);
    return Math.max(Math.min(15000, cost * (busy ? 2 : 9)), busy ? 33 : idle < 60000 ? 66 : 1000);
  }
  function next(wait = 0) {
    if (timer) clearTimeout(timer);
    due = performance.now() + wait;
    timer = setTimeout(() => requestAnimationFrame(loop), wait);
  }

  function words() {
    const ring = RINGS.find(([id]) => id === over);
    const value = ring && target[ring[0]];
    $('corestate').textContent = ring ? (value == null ? 'No reading' : `${Math.round(value)}${ring[3]}`) : looks[state].words;
    $('corenote').textContent = ring ? ring[1] : '';
  }

  const stage = $('core');
  stage.addEventListener('pointermove', (e) => {
    const box = canvas.getBoundingClientRect(), half = box.width / 2;
    const x = (e.clientX - box.left - half) / half, y = (e.clientY - box.top - half) / half, r = Math.hypot(x, y) / 0.96;
    const i = Math.round((r - 0.68) / 0.105);
    // The open quarter at the top left has no ring.
    over = r > 0.62 && r < 0.95 && !(x < 0 && y < 0) ? RINGS[Math.min(2, Math.max(0, i))][0] : null;
    words();
    wake();
  });
  stage.addEventListener('pointerleave', () => { over = null; words(); });
  function wake() {
    lastTouch = performance.now();
    if (!visible() || painting || (timer && cost > 100)) return;   // On a slow device, typing comes first.
    if (!timer || due - performance.now() > pace()) next(still ? 0 : pace());
  }
  addEventListener('pointermove', (e) => {
    leanTo = [(e.clientX / innerWidth - 0.5) * 0.9, (e.clientY / innerHeight - 0.5) * -0.5];
    if (!still) wake();
  });
  addEventListener('keydown', wake);
  addEventListener('resize', () => next());
  document.addEventListener('visibilitychange', () => next());
  document.addEventListener('view', () => next());

  return {
    set(s) {
      if (s === state) return;
      state = s;
      stage.dataset.state = s;
      words();
      if (visible()) next();
    },
    get state() { return state; },
    pulse(strength = 0.5) {
      pulse = Math.min(1, pulse + strength);
      if (!still) wake();
    },
    readings(values) {
      const moved = RINGS.some(([id]) => Math.round(values[id] ?? -1) !== Math.round(target[id] ?? -1));
      Object.assign(target, values);
      if (over) words();
      if (still && moved && visible()) next();
    },
    get still() { return still; },
    get cost() { return cost; },
    set still(v) {
      still = v;
      document.documentElement.classList.toggle('still', v);
      try { localStorage.setItem('still', v ? 'yes' : 'no'); } catch { /* Not remembered. */ }
      next();
    },
    start() {
      document.documentElement.classList.toggle('still', still);
      stage.dataset.state = state;
      words();
      next();
    },
  };
})();
core.start();
