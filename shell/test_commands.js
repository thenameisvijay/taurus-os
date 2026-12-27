// Run with: node --test shell/test_commands.js
const test = require('node:test');
const assert = require('node:assert');
const { understand, yesOrNo } = require('./ui/commands.js');

const known = {
  devices: [
    { id: 'k', name: 'Kitchen plug', kind: 'plug', can_dim: false, on: false, level: null },
    { id: 'l', name: 'Living room lamp', kind: 'light', can_dim: true, on: true, level: 80 },
    { id: 'b', name: 'Bedroom light', kind: 'light', can_dim: true, on: false, level: 40 },
    { id: 'h', name: 'Heater', kind: 'plug', can_dim: false, on: true, level: null }],
  bluetooth: [
    { address: 'A', name: 'AirPods Pro', kind: 'Sound', paired: true, connected: true },
    { address: 'S', name: 'Xiaomi Soundbar 2.0', kind: 'Sound', paired: true, connected: false }],
};
const short = (text, k = known) => {
  const r = understand(text, k);
  return r?.orders ? r.orders.map((o) => `${o.capability} ${Object.values(o.args).join(' ')}`).join('; ') : r && (r.unclear ? 'unclear' : JSON.stringify(r));
};

test('orders, as people and the recogniser write them', () => {
  for (const [text, want] of [
    ['Then the living room lamp to have.', 'home.dim l 50'], ['Twitch the heater on', 'home.switch h true'], ['Ten off bluetooth', 'bluetooth.power false'],
    ['turned off a living room lamp.', 'home.switch l false'], ['Switched on the heater', 'home.switch h true'],
    ['Turn off the living room lamp.', 'home.switch l false'], ['Turn off the living room lamb.', 'home.switch l false'], ['Turn off the living room limp', 'home.switch l false'],
    ['turn the heater on', 'home.switch h true'], ['Could you switch on the plug in the kitchen, please?', 'home.switch k true'], ['Kitchen plug off', 'home.switch k false'],
    ['Turn off all the lights.', 'home.switch l false; home.switch b false'], ['Turn everything off', 'home.switch k false; home.switch l false; home.switch b false; home.switch h false'],
    ['Dim the bedroom light to 30%.', 'home.dim b 30'], ['Dim the bedroom light to thirty per cent.', 'home.dim b 30'], ['Tim the bedroom light to thirty percent', 'home.dim b 30'],
    ['set the living room lamp to twenty five percent', 'home.dim l 25'], ['Dim the living room lamp', 'home.dim l 55'], ['Set the bedroom light to half', 'home.dim b 50'],
    ['Set the volume to 40.', 'sound.volume 40'], ['Set the volume to forty', 'sound.volume 40'], ['volume to a hundred', 'sound.volume 100'], ['Mute', 'sound.mute true'], ['unmute the sound', 'sound.mute false'],
    ['louder', '{"louder":15}'], ['Turn it down.', '{"louder":-15}'], ['Turn off Bluetooth.', 'bluetooth.power false'], ['Switch Wi-Fi off', 'wifi.power false'],
    ['Disconnect my headphones.', 'bluetooth.disconnect A'], ['This connect my headphones', 'bluetooth.disconnect A'], ['Disconnect Bluetooth', 'bluetooth.disconnect A'], ['disconnect the airpods', 'bluetooth.disconnect A'],
    ['Connect to the soundbar', 'bluetooth.connect S'], ['Disconnect the wifi', '{"wifi":"leave"}'], ['Never mind.', '{"stop":true}'],
  ]) assert.equal(short(text), want, text);
});

test('looks around', () => {
  const both = '{"find":["home","bluetooth"]}', smart = '{"find":["home"]}', blue = '{"find":["bluetooth"]}';
  for (const [text, want] of [
    ['Find the smart devices around me', both], ['find all the devices that are around me.', both], ['Can you find the devices around me and read out everything?', both], ['Scan for devices', both],
    ['What devices are nearby?', both], ['Look for smart plugs', smart], ['Find my Tapo switch', smart], ['Search for Zigbee devices', smart], ['Find Bluetooth devices', blue], ['Scan for smart Bluetooth devices', both],
  ]) assert.equal(short(text), want, text);
  for (const text of ['Find a device to open wine bottles', 'Find the files on this device', 'Which device should I buy', 'What smart devices are worth it', 'Look at the stars around me', 'List my smart devices']) assert.equal(understand(text, known), null, text);
});

test('connects from the list that was read out', () => {
  const k = { ...known, nearby: [{ id: 'd', name: 'Desk strip', kind: 'plug', needs: null }, { address: 'H', name: 'JBL Flip', kind: '' }, { id: 't', name: 'Tapo S505', kind: 'plug', needs: 'Tapo S505 needs your account.' }] };
  for (const [text, want] of [
    ['Connect the first one', 'home.connect d'], ['Connect to the second one.', 'bluetooth.connect H'], ['connect number two', 'bluetooth.connect H'], ['Connect the desk strip', 'home.connect d'],
    ['Connect to the JBL', 'bluetooth.connect H'], ['Connect all of them', 'home.connect d; bluetooth.connect H'], ['Connect the soundbar', 'bluetooth.connect S'], ['Disconnect the heater', 'home.disconnect h'],
    ['Connect the ninth one', 'unclear'], ['Connect it', 'unclear'],
  ]) assert.equal(short(text, k), want, text);
  assert.equal(understand('Connect the Tapo', k).unclear, 'Tapo S505 needs your account.');
  assert.equal(short('Connect it', { ...known, nearby: [k.nearby[0]] }), 'home.connect d');
  assert.match(understand('Connect the heater', k).unclear, /already/);
});

test('asks instead of guessing', () => {
  assert.equal(understand('Turn on the kitchen flood', known).maybe, 'Kitchen plug');
  assert.equal(understand('Turn off the luge', known).maybe, 'Kitchen plug');
  assert.equal(short('Dim the bedroom light to something'), 'unclear');
  assert.equal(short('Turn off the light'), 'unclear');
  assert.equal(short('Turn off the garage light'), 'unclear');
  assert.equal(short('Dim the heater to 20'), 'unclear');
  assert.equal(short('Turn off the lamp', { devices: [], bluetooth: [] }), 'unclear');
  assert.equal(short('Disconnect my headphones', { ...known, bluetooth: [] }), 'unclear');
});

test('leaves conversation to the AI', () => {
  for (const text of ['What is the weather like?', 'Tell me about the lights of Paris', 'Write a poem about turning off the lamp', 'How do I set up a printer?', 'Why is the sky blue?', 'In the morning I go to work', 'Which lamp is on', 'Set a good example', 'Is the heater on fire', 'What goes on', 'Check how hot the Pi is and set the volume to 40']) assert.equal(understand(text, known), null, text);
});

test('yes and no', () => {
  assert.equal(yesOrNo('Yes.'), true);
  assert.equal(yesOrNo('Yeah, go ahead'), true);
  assert.equal(yesOrNo("No, don't."), false);
  assert.equal(yesOrNo('Yes, no, wait'), false);
  assert.equal(yesOrNo('What was that?'), null);
});
