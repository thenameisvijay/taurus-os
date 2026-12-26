'use strict';
// Smart home: plugs and lights on the person's own network.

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
  const wanted = house.devices.map(homeRow);
  for (const id of house.rows.keys()) if (!house.devices.some((d) => d.id === id)) house.rows.delete(id);
  const list = $('homelist');
  if (!wanted.length) {
    const li = document.createElement('li');
    li.textContent = 'No devices yet. Set them up once in their maker’s app, on this same network, then press Look for devices. Kasa, Tapo, WiZ, Philips Hue and Shelly work.';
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
};
document.addEventListener('view', (e) => {
  house.open = e.detail === 'home';
  if (house.open) refreshHome();
});
setInterval(() => { if (house.open && !document.hidden) refreshHome(); }, 10000);
