'use strict';
// The top bar's Wi-Fi, Bluetooth and clock panels, and the power buttons.

const net = { status: null, region: null };

const button = (text, kind, onclick) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = kind;
  b.textContent = text;
  b.onclick = onclick;
  return b;
};

async function read(capability) {
  return (await actionPost('', { capability, source: 'desktop' })).result;
}

function say(panel, text, bad) {
  const p = $(panel).querySelector('.say');
  p.textContent = text ?? '';
  p.classList.toggle('bad', Boolean(bad));
}

async function refreshNet() {
  try {
    net.status = await read('network.status');
  } catch {
    net.status = null;
  }
  const s = net.status;
  const wifi = s?.connections.find((c) => c.type === '802-11-wireless');
  const look = (id, state, live, words) => {
    attr($(id), 'class', `quick ${live ? 'live' : state === 'on' ? 'idle' : 'off'}`);
    attr($(id), 'aria-label', words);
    attr($(id), 'title', words);
  };
  look('wifibutton', s?.wifi, wifi, wifi ? `Wi-Fi: connected to ${wifi.name}` : `Wi-Fi: ${s?.wifi ?? 'unknown'}`);
  look('btbutton', s?.bluetooth, false, `Bluetooth: ${s?.bluetooth ?? 'unknown'}`);
  for (const [id, state] of [['wifiswitch', s?.wifi], ['btswitch', s?.bluetooth]]) {
    attr($(id), 'aria-checked', String(state === 'on'));
    flag($(id), 'disabled', state !== 'on' && state !== 'off');
  }
}

// One kind of thing to connect to: Wi-Fi networks or Bluetooth devices.
function connector({ panel, power, toggle, name, list, state, key, describe, missing, before }) {
  const root = $(panel);
  let busy = false;
  let round = 0;   // Marks replies to an older question as out of date.

  async function run(text, work) {
    if (busy) return;
    busy = true;
    round += 1;
    root.setAttribute('aria-busy', 'true');
    root.querySelectorAll('ul button, .again').forEach((b) => { b.disabled = true; });
    say(panel, text);
    let failure = null;
    try {
      await work();
    } catch (e) {
      failure = e.message;
    }
    busy = false;
    root.removeAttribute('aria-busy');
    await refreshNet();
    await refresh(failure);
  }

  async function refresh(failure) {
    const mine = ++round;
    const again = root.querySelector('.again');
    const on = net.status?.[state] === 'on';
    again.hidden = !on;
    if (!on) {
      root.querySelector('ul').replaceChildren();
      say(panel, failure ?? (net.status?.[state] === 'off' ? `${name} is off.` : missing), failure);
      return;
    }
    again.disabled = true;
    say(panel, failure ?? 'Looking nearby', failure);
    try {
      const items = (await read(list))[key];
      if (mine !== round) return;
      root.querySelector('ul').replaceChildren(...items.map((item) => row(item)));
      if (!failure) say(panel, items.length ? '' : 'Nothing found nearby.');
    } catch (e) {
      if (mine === round) say(panel, e.message, true);
    }
    if (mine === round) again.disabled = false;
  }

  function row(item) {
    const li = document.createElement('li');
    const main = button('', '', () => {
      const wasOpen = li.childElementCount > 1;
      root.querySelectorAll('li > :not(:first-child)').forEach((el) => el.remove());
      if (wasOpen) return;
      const more = d.open({ run, close: () => more?.remove() });
      if (more) {
        li.append(more);
        more.querySelector('input, button')?.focus();
      }
    });
    const d = describe(item);
    const title = document.createElement('span');
    title.textContent = visible(d.name);
    const note = document.createElement('small');
    note.textContent = d.note;
    main.append(title, note);
    main.disabled = Boolean(d.disabled);
    li.classList.toggle('on', Boolean(item.connected));
    li.append(main);
    return li;
  }

  $(toggle).onclick = () => {
    const on = $(toggle).getAttribute('aria-checked') !== 'true';
    run(`Switching ${name} ${on ? 'on' : 'off'}`, () => performNow(power, { on }));
  };
  root.querySelector('.again').onclick = () => refresh();
  root.addEventListener('toggle', async (e) => {
    if (e.newState !== 'open' || busy) return;
    if (await before?.()) return;
    await refreshNet();
    refresh();
  });
}

// Buttons for something already known: connect or disconnect, and forget.
function choices(...buttons) {
  const div = document.createElement('div');
  div.className = 'choices';
  div.append(...buttons);
  return div;
}
const forget = (run, capability, args) => button('Forget', 'plain', async () => {
  const outcome = await perform(capability, args, 'desktop', '').catch((e) => ({ state: 'failed', message: e.message }));
  $(capability.startsWith('wifi') ? 'wifipanel' : 'btpanel').showPopover();
  if (outcome.state === 'failed') run('', () => { throw new Error(outcome.message); });
});

connector({
  panel: 'wifipanel', power: 'wifi.power', toggle: 'wifiswitch', name: 'Wi-Fi', list: 'wifi.list', state: 'wifi', key: 'networks',
  missing: 'No Wi-Fi adapter was found.',
  // Radio rules differ by country, so Pi OS keeps Wi-Fi blocked until one is chosen.
  before: async () => {
    if (net.region?.country) return false;
    await loadRegion();
    if (!net.region || net.region.country) return false;
    $('clockpanel').showPopover();
    say('clockpanel', 'Choose your country first. Wi-Fi rules depend on it.');
    return true;
  },
  describe: (n) => ({
    name: n.name,
    note: n.connected ? 'Connected' : !n.supported ? 'Not supported yet' : n.saved ? 'Saved' : `${n.locked ? 'Locked' : 'Open'}, ${n.signal > 66 ? 'strong' : n.signal > 33 ? 'fair' : 'weak'}`,
    disabled: !n.supported && !n.saved,
    open: ({ run }) => {
      const join = (password) => run(`Connecting to ${n.name}`, () => performNow('wifi.connect', { network: n.name, password }));
      if (n.connected) {
        return choices(button('Disconnect', 'plain', () => run('Disconnecting', () => performNow('wifi.disconnect', { network: n.name }))),
          forget(run, 'wifi.forget', { network: n.name }));
      }
      if (!n.locked) {
        join('');
        return null;
      }
      const form = document.createElement('form');
      const input = document.createElement('input');
      Object.assign(input, { type: 'password', autocomplete: 'off', placeholder: n.saved ? 'New password, if it changed' : 'Password', maxLength: 128 });
      input.setAttribute('aria-label', `Password for ${n.name}`);
      const reveal = document.createElement('label');
      reveal.className = 'reveal';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.onchange = () => { input.type = box.checked ? 'text' : 'password'; };
      reveal.append(box, 'Show');
      const go = button('Connect', 'action');
      go.type = 'submit';
      form.append(input, reveal, ...(n.saved ? [forget(run, 'wifi.forget', { network: n.name })] : []), go);
      form.onsubmit = (e) => {
        e.preventDefault();
        if (n.saved || input.value) join(input.value);
      };
      return form;
    },
  }),
});

connector({
  panel: 'btpanel', power: 'bluetooth.power', toggle: 'btswitch', name: 'Bluetooth', list: 'bluetooth.list', state: 'bluetooth', key: 'devices',
  missing: 'No Bluetooth adapter was found.',
  describe: (d) => ({
    name: d.name,
    note: d.connected ? 'Connected' : d.paired ? 'Paired' : d.kind || 'New',
    open: ({ run }) => {
      const args = { address: d.address };
      const connect = () => run(`Connecting to ${d.name}`, async () => {
        await performNow('bluetooth.connect', args);
        if (d.kind === 'Sound') await playThrough(d);
      });
      if (!d.paired) {
        connect();
        return null;
      }
      return choices(d.connected ? button('Disconnect', 'plain', () => run('Disconnecting', () => performNow('bluetooth.disconnect', args)))
        : button('Connect', 'action', connect), forget(run, 'bluetooth.forget', args));
    },
  }),
});

// ---- Date, time and region

function showZones() {
  const c = net.region.countries.find((x) => x.code === $('country').value);
  $('zone').replaceChildren(...(c?.zones ?? []).map((z) => new Option(z.split('/').slice(1).join(', ').replaceAll('_', ' ') || z, z)));
  if (c?.zones.includes(net.region.zone)) $('zone').value = net.region.zone;
  $('saveregion').disabled = !c;
}

async function loadRegion() {
  try {
    net.region = await read('region.status');
  } catch (e) {
    say('clockpanel', e.message, true);
    return;
  }
  const { countries, country } = net.region;
  $('country').replaceChildren(new Option('Choose your country', ''), ...countries.map((c) => new Option(c.name, c.code)));
  $('country').value = country ?? '';
  showZones();
}

$('country').onchange = showZones;
$('clockpanel').addEventListener('toggle', (e) => {
  if (e.newState !== 'open') return;
  if (net.region?.country) say('clockpanel', '');
  loadRegion();
});
$('region').onsubmit = async (e) => {
  e.preventDefault();
  $('saveregion').disabled = true;
  say('clockpanel', 'Saving');
  try {
    const { message: text } = await performNow('region.set', { country: $('country').value, zone: $('zone').value });
    say('clockpanel', text);
  } catch (error) {
    say('clockpanel', error.message, true);
  }
  await loadRegion();
  refreshNet();
};

$('motion').setAttribute('aria-checked', String(!core.still));
$('motion').onclick = () => {
  core.still = !core.still;
  $('motion').setAttribute('aria-checked', String(!core.still));
};

// ---- Power

for (const [id, capability, doing] of [['restart', 'system.restart', 'Restarting'], ['shutdown', 'system.shutdown', 'Shutting down']]) {
  $(id).onclick = async () => {
    try {
      const outcome = await perform(capability, {}, 'desktop', '');
      if (outcome.state === 'cancelled') return;
      message = outcome.state === 'done' && !info?.simulated ? doing : outcome.message;
    } catch (e) {
      message = e.message;
    }
    status(true);
    setTimeout(() => { message = ''; }, 15000);
  };
}

refreshNet();
setInterval(refreshNet, 30000);
