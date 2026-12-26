'use strict';
// The sound menu: which speaker and microphone are used, how loud, and a way to test them.

const sound = { busy: false, dragging: false };

function soundIcon(speaker) {
  const off = !speaker || speaker.muted || speaker.volume === 0;
  attr($('soundbutton').querySelector('use'), 'href', off ? '#i-muted' : '#i-sound');
  attr($('soundbutton'), 'class', `quick ${speaker ? 'idle' : 'off'}`);
  attr($('soundbutton'), 'aria-label', !speaker ? 'Sound: no speaker' : speaker.muted ? `Sound: ${speaker.name}, muted` : `Sound: ${speaker.name}, ${speaker.volume}%`);
}

async function refreshSound(text, bad) {
  let s;
  try {
    s = await read('sound.status');
  } catch (e) {
    soundIcon(null);
    $('speaker').hidden = $('mic').hidden = true;
    say('soundpanel', e.message, true);
    return;
  }
  soundIcon(s.outputs.find((d) => d.current));
  if (!$('soundpanel').matches(':popover-open') || sound.dragging) return;
  if (text !== undefined) say('soundpanel', text, bad);
  half('speaker', s.outputs, { choose: 'sound.output', level: 'sound.volume', mute: 'sound.mute', test: 'sound.test-speaker', testing: 'Playing',
    none: 'No speaker was found. Use a screen with sound, a USB speaker or a Bluetooth speaker.' });
  half('mic', s.inputs, { choose: 'sound.input', level: 'sound.mic-volume', mute: 'sound.mic-mute', test: 'sound.test-mic', testing: 'Speak now. Recording for 4 seconds',
    none: 'No microphone was found. The Raspberry Pi has none built in, so plug in a USB microphone or webcam.' });
}

async function soundDo(doing, capability, args) {
  if (sound.busy) return;
  sound.busy = true;
  say('soundpanel', doing);
  let text = '', bad = false;
  try {
    text = (await performNow(capability, args)).message;
  } catch (e) {
    [text, bad] = [e.message, true];
  }
  sound.busy = false;
  await refreshSound(text, bad);
}

function half(id, devices, does) {
  const root = $(id), current = devices.find((d) => d.current);
  root.hidden = false;
  for (const el of root.querySelectorAll('.level, .choices')) flag(el, 'hidden', !current);
  // Rebuilt only when something changed, so keyboard focus stays where it is.
  const key = JSON.stringify(devices.map((d) => [d.id, d.name, d.current]));
  if (root.dataset.key !== key) {
    root.dataset.key = key;
    root.querySelector('ul').replaceChildren(...devices.map((d) => {
      const li = document.createElement('li');
      li.classList.toggle('on', d.current);
      const b = button('', '', () => { if (!d.current) soundDo(`Switching to ${visible(d.name)}`, does.choose, { device: d.id }); });
      const name = document.createElement('span'), note = document.createElement('small');
      name.textContent = visible(d.name);
      note.textContent = d.current ? 'In use' : d.bluetooth ? 'Bluetooth' : '';
      b.append(name, note);
      b.setAttribute('aria-pressed', String(d.current));
      li.append(b);
      return li;
    }));
    if (!devices.length) {
      const li = document.createElement('li');
      li.className = 'none';
      li.textContent = does.none;
      root.querySelector('ul').append(li);
    }
  }
  if (!current) return;
  const slider = root.querySelector('input'), shown = root.querySelector('output'), mute = root.querySelector('.mute');
  slider.value = current.volume ?? 0;
  put(shown, current.muted ? 'Muted' : `${current.volume ?? '–'}%`);
  slider.oninput = () => { sound.dragging = true; put(shown, `${slider.value}%`); };
  slider.onchange = () => { sound.dragging = false; soundDo('', does.level, { level: Number(slider.value) }); };
  put(mute, current.muted ? 'Unmute' : 'Mute');
  mute.onclick = () => soundDo('', does.mute, { on: !current.muted });
  root.querySelector('.test').onclick = () => soundDo(does.testing, does.test);
}

/** After a Bluetooth speaker connects, waits for it to appear and sends the sound there. */
async function playThrough(device) {
  for (let i = 0; i < 10; i += 1) {
    const s = await read('sound.status');
    const found = s.outputs.find((d) => d.bluetooth?.toUpperCase() === device.address.toUpperCase());
    if (found) {
      if (!found.current) await performNow('sound.output', { device: found.id });
      // Headphones with a microphone take over both ways, so voice goes through them too.
      const mic = s.inputs.find((d) => d.bluetooth?.toUpperCase() === device.address.toUpperCase());
      if (mic && !mic.current) await performNow('sound.input', { device: mic.id });
      refreshSound();
      return;
    }
    if (s.inputs.some((d) => d.bluetooth?.toUpperCase() === device.address.toUpperCase())) return;   // A microphone only.
    await new Promise((r) => { setTimeout(r, 1000); });
  }
  throw new Error(`${device.name} is connected, but does not offer to play sound. Disconnect it and connect again.`);
}

$('soundpanel').addEventListener('toggle', (e) => { if (e.newState === 'open') refreshSound('Looking').then(() => { if (!$('speaker').hidden) say('soundpanel', ''); }); });
setInterval(() => { if (!sound.busy && $('soundpanel').matches(':popover-open')) refreshSound(); }, 3000);
setInterval(() => { if (!sound.busy && !document.hidden) refreshSound(); }, 30000);
refreshSound();
