'use strict';
// Voice. The helper program listens and speaks; this decides what its words mean. Only this page
// can reach it, through the desktop window, so voice does not exist in an ordinary browser.

const voice = (() => {
  const VOICES = ['bella', 'nicole', 'warrior'];
  let state = 'gone', spoken = 0, question = null, talking = false, doubt = null, choosing = null;
  const remembered = (k, other) => { try { return localStorage.getItem(k) ?? other; } catch { return other; } };
  const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* Not remembered. */ } };
  const order = (o) => dispatchEvent(new CustomEvent('taurus-voice-order', { detail: JSON.stringify(o) }));
  const say = (text) => { if (text) order({ say: String(text) }); };
  const called = () => remembered('name', '') || 'Taurus';
  const WORDS = { listening: 'Listening', understanding: 'One moment', speaking: 'Speaking' };

  function show() {
    const live = state in WORDS, wake = remembered('wake', 'yes') === 'yes';
    flag($('micbutton'), 'hidden', state === 'gone');
    flag($('voicepart'), 'hidden', state === 'gone');
    attr($('micbutton'), 'class', `quick ${live ? 'live' : state === 'waiting' ? 'idle' : 'off'}`);
    attr($('micbutton'), 'aria-label', live ? `${WORDS[state]}. Press to stop` : state === 'waiting' ? `Waiting for “Hey ${called()}”. Press to talk now` : 'Press to talk');
    put($('micwords'), WORDS[state] ?? '');
    attr($('wake'), 'aria-checked', String(wake));
    for (const e of document.querySelectorAll('.wakename')) put(e, called());
    attr($('micbutton'), 'title', $('micbutton').getAttribute('aria-label'));
  }

  /** Asks before acting on a name that was not heard well. */
  function didYouMean(name, orders) {
    doubt = orders;
    say(`Did you mean ${name}?`);
    order({ listen: true });
  }

  function hush() {
    order({ hush: true });
    question = doubt = choosing = null;
  }

  /** After a list was read out. The answer may be just "yes", "the second one" or a name. */
  function whichOne(text, nearby, only) {
    say(text);
    if (only) doubt = only; else choosing = nearby;
    order({ listen: true });
  }

  /** Reads a reply aloud while it is still being written, a sentence at a time. */
  function along(text, over) {
    if (text.length < spoken) spoken = 0;
    const rest = text.slice(spoken);
    const end = over ? rest.length : (rest.match(/^[\s\S]*[.!?](?=\s)|^[\s\S]*\n/)?.[0].length ?? 0);
    if (end) {
      say(rest.slice(0, end));
      spoken += end;
    }
    if (over) spoken = 0;
  }

  /** Puts an approval question into words. What cannot be undone still needs a hand on the screen. */
  function askAloud(request, byAi) {
    question = null;   // A spoken yes only ever counts for the box it was asked about.
    if (!byAi || !talking || state === 'gone') return;
    if (!request.undoable) {
      say(`${request.title}? That cannot be undone, so please confirm it on the screen.`);
      return;
    }
    const details = Object.entries(request.args).map(([k, v]) => describeArg(k, v).join(' ')).join(', ');
    question = { request, tries: 0 };
    say(`Shall I? ${request.title}. ${details}.`);
    order({ listen: true });
  }

  function answer(text) {
    const said = yesOrNo(text), box = $('approval');
    if (!box.open || !question) return;
    if (said === null) {
      question.tries += 1;
      if (question.tries > 2) { say('I will leave it for you on the screen.'); question = null; return; }
      say('Yes or no?');
      order({ listen: true });
      return;
    }
    question = null;
    if (said) $('appyes').onclick(); else $('appno').onclick();
  }

  async function heard(text) {
    if (question && $('approval').open) { answer(text); return; }
    question = null;
    if (doubt) {   // "Did you mean the kitchen plug?" Anything but yes or no is a new order.
      const orders = doubt, said = yesOrNo(text);
      doubt = null;
      if (said === false) { say('All right.'); return; }
      if (said) { ai.spoken = true; await carryOut(orders); return; }
    }
    const nearby = choosing;
    choosing = null;
    if (nearby && yesOrNo(text) === false) { say('All right.'); return; }
    if (nearby && !/^\W*connect/i.test(text)) {
      const r = understand(`connect ${text}`, { devices: [], bluetooth: [], nearby });
      if (r?.orders || nearby.some((d) => d.needs === r?.unclear)) text = `Connect ${text.replace(/^./, (c) => c.toLowerCase())}`;
    }
    const meant = understand(text, { devices: [], bluetooth: [] });
    if (meant?.stop) {
      hush();
      ai.abort?.abort();
      return;
    }
    if (ai.abort) { say('One moment. I am still on your last question.'); return; }
    const goal = text.match(/^(?:please )?(?:ask|tell|have|let) (?:the |my )?(?:master )?agents?(?: to)? (.+)/i);
    if (goal && !ai.agentsWorking && ai.status?.engine.state === 'ready') {
      openView('models');
      say('On it.');
      delegate(goal[1]);
      return;
    }
    if (ai.view !== 'chat' && !$('approval').open) openView('chat');
    talking = true;
    try {
      await ask(text, true);
    } finally {
      talking = false;
    }
  }

  addEventListener('taurus-voice-event', (e) => {
    const event = JSON.parse(e.detail);
    if (event.state) state = event.state;
    if (event.woke) core.pulse?.(1);
    if (event.heard) heard(event.heard);
    if (event.nothing) { doubt = choosing = null; if (question) answer(''); }
    if (event.error) complain(event.error);
    if (event.named) named(event);
    if (event.unnamed) put($('namesay'), event.unnamed);
    show();
  });
  /** The helper has checked the new wake word and already answers to it. */
  function named({ named: name, greeting }) {
    const changed = name !== called();
    remember('name', name === 'Taurus' ? '' : name);
    $('wakeword').value = name;
    put($('namesay'), greeting ? `Say “Hey ${name}”. It is too short to notice on its own.` : changed ? `Now answers to “${name}” and “Hey ${name}”. Try it a few times: some names are harder to hear than others.` : '');
  }
  function complain(text) {
    message = text;
    status(true);
    setTimeout(() => { message = ''; }, 8000);
  }

  $('approval').addEventListener('close', () => { question = null; });
  $('micbutton').onclick = () => {
    if (state in WORDS) { hush(); ai.abort?.abort(); } else order({ listen: true });
  };
  $('wake').onclick = () => {
    const on = remembered('wake', 'yes') !== 'yes';
    remember('wake', on ? 'yes' : 'no');
    order({ wake: on });
    show();
  };
  $('nameform').onsubmit = (e) => {
    e.preventDefault();
    put($('namesay'), 'One moment');
    order({ name: $('wakeword').value });
  };
  const chosen = remembered('voice', '');
  $('voicename').value = VOICES.includes(chosen) ? chosen : VOICES[0];
  $('voicename').onchange = () => {
    remember('voice', $('voicename').value);
    order({ hush: true });
    order({ voice: $('voicename').value, say: 'This is how I sound now. I hope it was worth it.' });
  };
  order({ wake: remembered('wake', 'yes') === 'yes', voice: $('voicename').value, name: remembered('name', '') });
  show();
  return { say, whichOne, along, askAloud, didYouMean, hush, get state() { return state; } };
})();

/** Carries out a plain order. False when the words are not one, or it is unclear to the AI too. */
async function obey(text) {
  if (!/\b(?:on|off?|dim|tim|brighten|set|put|turn|switch|make|change|lower|raise|louder|quieter|softer|mute|unmute|volume|find|scan|search|look|discover|detect|devices?|gadgets?|(?:dis|re|this )?connect|unpair|drop)\b/i.test(text)) return false;
  const known = { devices: [], bluetooth: [] };
  const relative = /\b(?:dim|brighten)\b/i.test(text) && !/\d|per ?cent|\bhalf\b|\bfull\b/i.test(text);
  // Only what the words could be about is looked up.
  const search = understand(text, { ...known, nearby: [] });
  if (search?.find) { await lookAround(text, search.find); return true; }
  const linking = /connect|unpair|drop/i.test(text);
  const [smart, wireless] = await Promise.all([read(relative ? 'home.list' : 'home.known'), linking ? read('bluetooth.known') : null].map((p) => Promise.resolve(p).catch(() => null)));
  known.devices = (smart?.devices ?? []).filter((d) => d.added !== false);
  known.bluetooth = wireless?.devices ?? [];
  known.nearby = linking ? stillNearby(smart?.devices ?? [], known.bluetooth) : [];
  let meant = understand(text, known);
  if (!meant) {
    // "Turn off the lamp and set the volume to 20": only when every part is a plain order.
    const parts = text.split(/\s*(?:,|\band then\b|\bthen\b|\band\b)\s*/i).filter(Boolean).map((p) => understand(p, known));
    if (parts.length < 2 || parts.length > 5 || !parts.every((p) => p?.orders && !p.maybe)) return false;
    meant = { orders: parts.flatMap((p) => p.orders) };
  }
  if (meant.stop) return false;
  bubble('user', text);
  $('welcome').hidden = true;
  if (meant.unclear) {
    bubble('note', meant.unclear);
    if (ai.spoken) voice.say(meant.unclear);
    renderChatState();
    return true;
  }
  if (meant.maybe) {
    bubble('note', `Did you mean ${visible(meant.maybe)}?`);
    if (ai.spoken) voice.didYouMean(meant.maybe, meant.orders);
    renderChatState();
    return true;
  }
  if (meant.louder) {
    const now = (await read('sound.status').catch(() => null))?.outputs.find((d) => d.current)?.volume ?? 50;
    meant = { orders: [{ capability: 'sound.volume', args: { level: Math.min(100, Math.max(0, now + meant.louder)) } }] };
  }
  if (meant.wifi) {
    const on = (await read('network.status').catch(() => null))?.connections.find((c) => c.type.includes('wireless'));
    if (!on) { bubble('note', 'Wi-Fi is not connected.'); if (ai.spoken) voice.say('Wi-Fi is not connected.'); return true; }
    meant = { orders: [{ capability: 'wifi.disconnect', args: { network: on.name } }] };
  }
  await carryOut(meant.orders);
  return true;
}

/** Together, but each with its own result and undo. */
async function carryOut(orders) {
  await Promise.all(orders.map(async ({ capability, args }) => {
    try {
      showOutcome(await performNow(capability, args), {});
    } catch (e) {
      bubble('note', e.message);
      if (ai.spoken) voice.say(e.message);
    }
  }));
  if (orders.some((o) => o.capability.startsWith('sound.'))) refreshSound();
  renderChatState();
}
