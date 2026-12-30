'use strict';
// Understands plain orders such as "turn off the kitchen lamp" without the AI model: at once, and
// at almost no cost. Anything it is not sure about goes to the AI instead. Orders here come from
// the person's own words, so they count as pressing the matching button.

const NUMBERS = { zero: 0, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, full: 100, maximum: 100, max: 100, half: 50, minimum: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };

function toLevel(words) {
  const text = words.replace(/\b(a|one) hundred\b/g, 'hundred').replace(/-/g, ' ').replace(/\bper ?cent\b|%/g, '').trim();
  if (/^\d{1,3}$/.test(text)) return Number(text) <= 100 ? Number(text) : null;
  const parts = text.split(/\s+/).map((w) => NUMBERS[w]);
  if (!parts.length || parts.some((n) => n === undefined)) return null;
  if (parts.length === 1) return parts[0];
  return parts.length === 2 && parts[0] >= 20 && parts[0] < 100 && parts[1] > 0 && parts[1] < 10 ? parts[0] + parts[1] : null;
}

/** 0 to 1: how alike two words are, by the letter pairs they share. Forgives a misheard ending. */
function alike(a, b) {
  if (a === b) return 1;
  if (a.replace(/s$/, '') === b.replace(/s$/, '')) return 0.95;
  const pairs = (w) => Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2));
  const x = pairs(a), y = pairs(b);
  if (!x.length || !y.length) return 0;
  let shared = 0;
  for (const p of x) { const i = y.indexOf(p); if (i >= 0) { shared += 1; y.splice(i, 1); } }
  return (2 * shared) / (a.length + b.length - 2);
}

const FILLER = new Set(['the', 'my', 'a', 'an', 'in', 'on', 'of', 'at', 'please', 'device', 'called', 'smart', 'from', 'to']);
const KIND = { switch: 'plug', switches: 'plug', light: 'light', lights: 'light', lamp: 'light', lamps: 'light', bulb: 'light', bulbs: 'light', plug: 'plug', plugs: 'plug', socket: 'plug', sockets: 'plug', outlet: 'plug' };
const tokens = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter((w) => w && !FILLER.has(w));

/** The things meant by some spoken words: one, several, or none. `unsure` is set on a list that needs asking about. */
function pick(said, things) {
  const words = tokens(said);
  if (!words.length) return [];
  if (/\b(all|every|everything)\b/i.test(said)) {
    const kind = words.map((w) => KIND[w]).find(Boolean);
    const rest = words.filter((w) => !KIND[w] && !['all', 'every', 'everything'].includes(w));
    const some = things.filter((t) => !kind || t.kind === kind);
    return rest.length ? some.filter((t) => rest.every((w) => tokens(t.name).some((n) => alike(w, n) >= 0.6))) : some;
  }
  // "The light" on its own names a kind, not a device. More than one means asking which.
  if (words.every((w) => /^(?:lights?|bulbs?|plugs?|sockets?)$/.test(w))) return things.filter((t) => t.kind === KIND[words[0]]);
  const scored = things.map((t) => {
    const name = tokens(t.name);
    // A word for the kind of thing also fits a device that is one but is not called so.
    const fit = (w) => Math.max(KIND[w] && KIND[w] === t.kind ? 0.55 : 0, ...name.map((n) => alike(w, n)));
    const heard = words.reduce((sum, w) => sum + fit(w), 0) / words.length;
    const covered = name.reduce((sum, n) => sum + Math.max(0, ...words.map((w) => alike(w, n))), 0) / (name.length || 1);
    // One word heard for certain, other than "light" or "plug", is what makes a match more than a guess.
    const certain = words.some((w) => !KIND[w] && name.some((n) => alike(w, n) >= 0.9));
    return { t, score: heard * 0.7 + covered * 0.3, heard, certain };
  }).filter((s) => s.heard >= 0.55 || (s.certain && s.heard >= 0.32)).sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  if (scored[0].heard < 0.55 || (!scored[0].certain && !words.some((w) => KIND[w]))) return Object.assign([scored[0].t], { unsure: true });
  const close = scored.filter((s) => scored[0].score - s.score < 0.08);
  return close.length === 1 ? [close[0].t] : close.map((s) => s.t);
}

// "Find the smart devices around me." Every word has to be one of these, so that "find a device to
// open wine bottles" stays a question for the AI.
const LOOKING = new Set(('a all and any anything are around available been by can close could do discover detect every everything find for from get give go have here home house i in is it kasa list look me my near nearby '
  + 'new now of on or out please read room scan search see show smart tapo tell that the them then there these things this to tuya us want what which wifi with you zigbee hue wiz shelly bluetooth blue tooth aloud '
  + 'device devices gadget gadgets plug plugs switch switches light lights lamp lamps bulb bulbs socket sockets speaker speakers headphones network').split(' '));
const HOME_ONLY = /\b(?:plugs?|switch(?:es)?|lights?|lamps?|bulbs?|sockets?|zigbee|tuya|tapo|kasa|hue|wiz|shelly)\b/;

function lookFor(s) {
  const words = s.replace(/wi-fi/g, 'wifi').replace(/[^a-z ]+/g, ' ').trim().split(/\s+/);
  if (words.length < 2 || words.length > 24 || !words.every((w) => LOOKING.has(w))) return null;
  if (!/\b(?:devices?|gadgets?|plugs?|switch(?:es)?|lights?|lamps?|bulbs?|sockets?|speakers?|headphones|things)\b/.test(s)) return null;
  if (!/\b(?:find|scan|search|discover|detect|look for)\b/.test(s) && !/\b(?:around|near|nearby|close)\b/.test(s)) return null;
  if (/\bblue ?tooth\b|\bspeakers?\b|\bheadphones\b/.test(s) && !/smart/.test(s)) return { find: ['bluetooth'] };
  return { find: HOME_ONLY.test(s) ? ['home'] : ['home', 'bluetooth'] };
}

const ORDINALS = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, sixth: 5, seventh: 6, eighth: 7, ninth: 8, tenth: 9 };

/** What to connect from the list that was just read out: "the second one", "number 3", "all of them", or a name. */
function fromList(said, nearby) {
  const s = said.replace(/^(?:to |the |my )+/, '');
  const at = s.match(/^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last)(?: one| device)?$/)?.[1];
  const number = s.match(/^(?:number|device) (.+)$/)?.[1];
  if (at) return [at === 'last' ? nearby.at(-1) : nearby[ORDINALS[at]]].filter(Boolean);
  if (number && toLevel(number)) return [nearby[toLevel(number) - 1]].filter(Boolean);
  if (/^(?:it|that|this|that one|this one)$/.test(s)) return nearby.length === 1 ? nearby : [];
  if (/^(?:all|both|everything|them|all of them|both of them|all devices|all the devices)$/.test(s)) return nearby.filter((d) => !d.needs);
  return null;
}

/**
 * Turns words into orders. `known` holds smart `devices` and `bluetooth` devices,
 * and what is `nearby`: found, but not connected yet.
 * Returns null (not an order), { unclear: "reason" } or { orders: [{ capability, args }] }, with
 * `maybe: "name"` beside the orders when the person should be asked first.
 */
function understand(text, known) {
  let s = text.toLowerCase().replace(/[’']/g, "'").replace(/^\W*(?:please|can you|could you|would you|will you|ok|okay|and|now)\b[\s,]*/i, '').replace(/^(?:please)\s+/, '')
    .replace(/^(?:twitch|swish|pitch|which)(?= .* (?:on|off)$)/, 'switch').replace(/^(?:ten|tern|torn) (?=on\b|off\b)/, 'turn ')
    .replace(/^(turn|switch|dim|lower|disconnect|connect|mute)(?:e?d|ed)\b/, '$1')   // "Turned off the lamp" is how the recogniser may write an order.
    .replace(/[\s,]*(?:please|for me|now|thanks|thank you)?[\s.!?,]*$/i, '').trim();
  // "Dim" and "half" are often misheard. Only undone when a level follows, so ordinary sentences stay as they are.
  s = s.replace(/ to (?:have|help|hat)$/, ' to half');
  const level = s.match(/^(?:them|then|dem|din|gin|jim|tim|him|in) (.+ to (.+))$/);
  if (level && toLevel(level[2]) !== null) s = `dim ${level[1]}`;
  const order = (capability, args) => ({ orders: [{ capability, args }] });
  let m;

  if (/^(?:stop|cancel|never ?mind|be quiet|quiet|shut up|enough|forget it)$/.test(s)) return { stop: true };
  if (/^(?:un ?mute)(?: (?:the )?(?:sound|volume|speakers?))?$/.test(s)) return order('sound.mute', { on: false });
  if (/^mute(?: (?:the )?(?:sound|volume|speakers?|everything|yourself))?$/.test(s)) return order('sound.mute', { on: true });
  if ((m = s.match(/^(?:set|turn|change|put|make|dim|lower|raise)?\s*(?:the |my |a )?(?:volume|sound)(?: up| down)?(?: to| at)? (.+)$/)) && toLevel(m[1]) !== null) return order('sound.volume', { level: toLevel(m[1]) });
  if (/^(?:louder|(?:turn |make )?(?:it|the (?:volume|sound)|volume) (?:up|louder)|turn up the (?:volume|sound)|raise the volume|increase the volume)$/.test(s)) return { louder: 15 };
  if (/^(?:quieter|softer|(?:turn |make )?(?:it|the (?:volume|sound)|volume) (?:down|quieter|softer)|turn down the (?:volume|sound)|lower the volume|decrease the volume)$/.test(s)) return { louder: -15 };

  const wanted = lookFor(s);
  if (wanted) return wanted;

  if ((m = s.match(/^(?:disconnect|this connect|unpair|drop)(?: from)? (.+)$/))) {
    if (/^(?:the |my )?(?:wi-?fi|wireless|internet|network)$/.test(m[1])) return { wifi: 'leave' };
    const smart = pick(m[1], known.devices);
    if (smart.length === 1 && !smart.unsure) return order('home.disconnect', { device: smart[0].id });
    const on = known.bluetooth.filter((d) => d.connected);
    if (!on.length) return { unclear: 'No Bluetooth device is connected.' };
    const generic = /^(?:the |my |all |every )*(?:blue ?tooth|devices?|everything|it|connections?|headphones?|head ?set|ear ?(?:phones?|pods|buds)|air ?pods|speakers?|sound ?bar)(?: (?:devices?|connections?|headphones?|speakers?))*$/.test(m[1]);
    const found = pick(m[1], on.map((d) => ({ ...d, kind: '' })));
    const meant = found.length === 1 ? found : generic && (on.length === 1 || /blue ?tooth|devices|everything|all|connections/.test(m[1])) ? on : [];
    if (!meant.length) return { unclear: on.length === 1 ? `Only ${on[0].name} is connected.` : `Which one? ${on.map((d) => d.name).join(', or ')}.` };
    return { orders: meant.map((d) => ({ capability: 'bluetooth.disconnect', args: { address: d.address } })) };
  }
  if ((m = s.match(/^(?:connect|reconnect)(?: to)? (.+)$/)) && !/wi-?fi|internet|network/.test(m[1])) {
    const nearby = known.nearby ?? [];
    const join = (d) => (d.id ? { capability: 'home.connect', args: { device: d.id } } : { capability: 'bluetooth.connect', args: { address: d.address } });
    const paired = known.bluetooth.filter((d) => d.paired && !d.connected);
    const listed = fromList(m[1], nearby);
    if (listed) {
      if (!listed.length) return { unclear: nearby.length ? 'Which one? Say its name.' : 'I have not looked around yet. Say: find the devices around me.' };
      return listed.length === 1 && listed[0].needs ? { unclear: listed[0].needs } : { orders: listed.map(join) };
    }
    const named = pick(m[1], [...nearby, ...paired.filter((d) => !nearby.some((n) => n.address === d.address)).map((d) => ({ ...d, kind: '' }))]);
    if (named.unsure) return { maybe: named[0].name, orders: [join(named[0])] };
    if (named.length === 1) return named[0].needs ? { unclear: named[0].needs } : { orders: [join(named[0])] };
    if (named.length) return { unclear: `Which one? ${named.slice(0, 4).map((d) => d.name).join(', or ')}.` };
    const already = pick(m[1], known.devices);
    if (already.length === 1 && !already.unsure) return { unclear: `${already[0].name} is connected already.` };
    const found = [];
    const meant = found.length === 1 ? found : /head|ear|pods|speaker|sound ?bar|blue/.test(m[1]) ? paired.filter((d) => d.kind === 'Sound') : [];
    if (meant.length === 1) return order('bluetooth.connect', { address: meant[0].address });
    return { unclear: meant.length ? `Which one? ${meant.map((d) => d.name).join(', or ')}.` : 'I do not know that device yet. Say: find the devices around me.' };
  }

  // Devices: "turn off X", "turn X off", "X off", "dim X to 30".
  const names = (words) => {
    const found = pick(words, known.devices);
    const many = /\b(?:all|every|everything|lights|lamps|plugs|bulbs)\b/.test(words);
    if (found.unsure) return { found, maybe: found[0].name };
    if (found.length === 1 || (found.length && many)) return { found };
    if (found.length) return { unclear: `Which one? ${found.slice(0, 4).map((d) => d.name).join(', or ')}.` };
    if (!KIND[tokens(words).at(-1)] && !many) return null;   // Perhaps not about a device at all.
    return { unclear: known.devices.length ? `I do not know a device called ${tokens(words).join(' ')}.` : 'I do not know any plugs or lights yet. Say: find the devices around me.' };
  };
  m = s.match(/^(?:turn|switch|power|put) (on|off|of)(?: the| my)? (.+)$/) || s.match(/^(?:turn|switch|power|put) (.+) (on|off)$/) || s.match(/^(.+) (on|off)$/);
  if (m) {
    const first = /^(?:on|off?)$/.test(m[1]);
    const on = (first ? m[1] : m[2]) === 'on', what = first ? m[2] : m[1];
    if (/^(?:the |my )?(?:blue|glue|flu|flute) ?(?:tooth|teeth|tube|too|tus)$/.test(what)) return order('bluetooth.power', { on });
    if (/^(?:the |my )?wi-?fi$/.test(what)) return order('wifi.power', { on });
    if (/^(?:the |my )?(?:sound|volume)$/.test(what)) return order('sound.mute', { on: !on });
    const r = names(what);
    if (!r?.found) return r;
    return { orders: r.found.map((d) => ({ capability: 'home.switch', args: { device: d.id, on } })), ...(r.maybe && { maybe: r.maybe }) };
  }
  m = s.match(/^(?:dim|tim|set|put|brighten|change|turn|make|lower|raise)(?: down| up)? (.+?)(?: down| up| brightness)?(?: to| at)? ((?:a |one )?[\w-]+(?: \w+)?)(?: ?%| ?per ?cent)?$/);
  if (m && toLevel(m[2]) !== null) {
    const r = names(m[1]);
    if (!r?.found) return r;
    const able = r.found.filter((d) => d.can_dim);
    if (!able.length) return { unclear: `${r.found[0].name} can only be switched on and off.` };
    return { orders: able.map((d) => ({ capability: 'home.dim', args: { device: d.id, level: toLevel(m[2]) } })), ...(r.maybe && { maybe: r.maybe }) };
  }
  if ((m = s.match(/^(dim|brighten) (.+?)(?: down| up| a bit| a little)*$/))) {
    if (/ to /.test(m[2])) return { unclear: 'To what level? Say a number from 0 to 100.' };
    const r = names(m[2]);
    if (!r?.found) return r;
    const able = r.found.filter((d) => d.can_dim);
    if (!able.length) return { unclear: `${r.found[0].name} can only be switched on and off.` };
    return { orders: able.map((d) => ({ capability: 'home.dim', args: { device: d.id, level: Math.min(100, Math.max(5, (d.on ? d.level ?? 50 : 0) + (m[1] === 'dim' ? -25 : 25))) } })), ...(r.maybe && { maybe: r.maybe }) };
  }
  return null;
}

/** true for yes, false for no, null when neither is clear. */
function yesOrNo(text) {
  let s = text.toLowerCase().replace(/[^a-z' ]+/g, ' ').trim();
  if (/\b(?:no|nope|don't|do not|cancel|stop|never|nah|wait)\b/.test(s)) return false;
  return /^(?:yes|yeah|yep|yup|sure|ok|okay|approve|approved|do it|go ahead|go|please do|confirm|correct|affirmative)\b/.test(s) ? true : null;
}

if (typeof module !== 'undefined') module.exports = { understand, yesOrNo, toLevel, pick };
