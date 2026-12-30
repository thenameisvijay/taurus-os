'use strict';
// Smart home: plugs, switches and lights at the person's own home.

const house = { devices: [], rows: new Map(), busy: false, open: false, dragging: false };

function homeSay(text, bad) {
  put($('homesay'), text ?? '');
  $('homesay').classList.toggle('bad', Boolean(bad));
}

async function refreshHome() {
  if (house.busy || house.dragging || $('homelist').querySelector('h3 input')) return;
  try {
    house.devices = (await read('home.list')).devices;
  } catch (e) {
    homeSay(e.message, true);
    return;
  }
  renderHome();
}

async function homeDo(capability, args, doing) {
  house.busy = true;
  homeSay(doing ?? '');
  let text = '', bad = false;
  try {
    const done = await performNow(capability, args);
    text = done.message ?? done.result?.message;
  } catch (e) {
    [text, bad] = [e.message, true];
  }
  house.busy = false;
  homeSay(text, bad);
  await refreshHome();
}

/** Found, but not in use until the person says so. */
function nearbyRow(d) {
  const li = document.createElement('li'), about = document.createElement('div'), name = document.createElement('h3'), p = document.createElement('p');
  name.textContent = visible(d.name);
  p.className = 'about';
  p.textContent = d.needs ?? `${d.make} ${d.kind}. Not connected`;
  about.append(name, p);
  if (d.detail) {
    const detail = document.createElement('p');
    detail.className = 'hint';
    detail.textContent = `Technical detail: ${visible(d.detail)}`;
    about.append(detail);
  }
  const help = /Tuya/.test(d.make) ? 'tuyahelp' : 'tapohelp';
  li.append(about, d.needs
    ? button('Set up', 'plain', () => { $(help).open = true; $(help).scrollIntoView({ block: 'center' }); $(help).querySelector('input').focus(); })
    : button('Connect', 'action', () => homeDo('home.connect', { device: d.id }, 'Connecting')));
  return li;
}

function homeRow(d) {
  let row = house.rows.get(d.id);
  if (!row) {
    const el = document.createElement('li');
    el.innerHTML = '<div><h3></h3><p class="about"></p><div class="level" hidden><input type="range" min="1" max="100"><output></output></div></div><div class="actions"></div>';
    row = { el };
    const power = button('', 'switch', () => homeDo('home.switch', { device: d.id, on: !row.d.on }));
    power.setAttribute('role', 'switch');
    const slider = el.querySelector('input');
    slider.oninput = () => { house.dragging = true; put(el.querySelector('output'), `${slider.value}%`); };
    slider.onchange = () => { house.dragging = false; homeDo('home.dim', { device: d.id, level: Number(slider.value) }); };
    const remove = button('Remove', 'plain', () => {
      if (remove.textContent === 'Remove') { remove.textContent = 'Remove it?'; setTimeout(() => { remove.textContent = 'Remove'; }, 4000); } else homeDo('home.forget', { device: d.id });
    });
    el.querySelector('.actions').append(button('Rename', 'plain', () => rename(row)), remove, power);
    row.power = power;
    house.rows.set(d.id, row);
  }
  row.d = d;
  const name = row.el.querySelector('h3'), slider = row.el.querySelector('input[type=range]');
  put(name, visible(d.name));
  put(row.el.querySelector('.about'), `${d.make} ${d.kind}. ${d.reachable ? (d.on ? 'On' : 'Off') : 'Not answering'}`);
  attr(row.el, 'class', d.on ? 'on' : '');
  attr(row.power, 'aria-checked', String(Boolean(d.on)));
  attr(row.power, 'aria-label', visible(d.name));
  attr(slider, 'aria-label', `Brightness of ${visible(d.name)}`);
  flag(row.power, 'disabled', !d.reachable);
  flag(row.el.querySelector('.level'), 'hidden', !d.can_dim || !d.reachable);
  if (d.level != null) { slider.value = d.level; put(row.el.querySelector('output'), `${d.level}%`); }
  return row.el;
}

function rename(row) {
  const h = row.el.querySelector('h3'), input = document.createElement('input');
  input.value = row.d.name;
  input.maxLength = 60;
  input.setAttribute('aria-label', 'New name');
  let over = false;
  const end = (save) => {
    if (over) return;
    over = true;
    const name = input.value.trim();
    h.textContent = visible(row.d.name);
    if (save && name && name !== row.d.name) homeDo('home.rename', { device: row.d.id, name });
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); };
  input.onblur = () => end(true);
  h.replaceChildren(input);
  input.select();
}

function renderHome() {
  const nearby = house.devices.filter((d) => d.added === false), ours = house.devices.filter((d) => d.added !== false);
  const key = JSON.stringify(nearby);
  if ($('nearbylist').dataset.key !== key) {   // Left alone while nothing changed, so a click is never lost.
    $('nearbylist').dataset.key = key;
    $('nearbylist').replaceChildren(...nearby.map(nearbyRow));
  }
  flag($('nearbytitle'), 'hidden', !nearby.length);
  const wanted = ours.map(homeRow);
  for (const id of house.rows.keys()) if (!ours.some((d) => d.id === id)) house.rows.delete(id);
  const list = $('homelist');
  if (!wanted.length) {
    const li = document.createElement('li');
    li.textContent = 'Nothing is connected yet. Set devices up once in their maker’s app, on this same network, then press Look for devices. Kasa, Tapo, Tuya, WiZ, Philips Hue and Shelly work, and Zigbee with a USB radio.';
    list.replaceChildren(li);
  } else if (wanted.length !== list.children.length || wanted.some((el, i) => list.children[i] !== el)) list.replaceChildren(...wanted);
}

$('findhome').onclick = async () => {
  $('findhome').disabled = true;
  await homeDo('home.find', {}, 'Looking. This takes a few seconds');
  $('findhome').disabled = false;
};
$('tplink').onsubmit = async (e) => {
  e.preventDefault();
  const args = { user: $('tpuser').value, password: $('tppass').value };
  $('tplink').reset();
  await homeDo('home.account', args);
  if (!$('homesay').classList.contains('bad')) $('findhome').onclick();
};
$('tuya').onsubmit = async (e) => {
  e.preventDefault();
  const args = { region: $('tuyaregion').value, key: $('tuyakey').value.trim(), secret: $('tuyasecret').value.trim() };
  $('tuya').reset();
  await homeDo('home.tuya', args, 'Asking Tuya for the keys');
  if (!$('homesay').classList.contains('bad')) $('findhome').onclick();
};
$('zigbeepair').onclick = async () => {
  $('zigbeepair').disabled = true;
  await homeDo('home.pair', {}, 'Waiting for a device. Hold its button until its light blinks');
  $('zigbeepair').disabled = false;
};
document.addEventListener('view', (e) => {
  house.open = e.detail === 'home';
  if (house.open) refreshHome();
});
setInterval(() => { if (house.open && !document.hidden) refreshHome(); }, 10000);
