'use strict';
// Chat and Models. The conversation lives only in this page: it is never written to the card.

const ai = { status: null, history: [], abort: null, view: 'chat' };

async function aiPost(path, body) {
  const r = await fetch(`/v1/ai/${path}`, { method: 'POST', headers: { 'X-Taurus-Client': 'desktop' }, body: JSON.stringify(body ?? {}) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error.message);
  return data;
}

/** Sends a question and calls `take` for each event of the streamed answer. */
async function aiStream(path, body, signal, take) {
  const r = await fetch(`/v1/ai/${path}`, { method: 'POST', headers: { 'X-Taurus-Client': 'desktop' }, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error((await r.json()).error.message);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const event = line && JSON.parse(line);
      if (event?.error) throw new Error(event.error.message);
      if (event) take(event);
    }
  }
}

const gigabytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const modelName = (id) => ai.status?.models.find((m) => m.id === id)?.name ?? id;

function aiError(text) {
  $('aierror').hidden = !text;
  $('aierror').textContent = text ?? '';
}

async function refreshAi() {
  try {
    const r = await fetch('/v1/ai/status');
    ai.status = r.ok ? await r.json() : null;
  } catch {
    ai.status = null;
  }
  renderModels();
  renderAgents();
  renderChatState();
}

async function act(path) {
  aiError(null);
  try {
    ai.status = await aiPost(path);
  } catch (e) {
    aiError(e.message);
  }
  await refreshAi();
}

// ---- Models

function describe(m) {
  const e = ai.status.engine;
  const pct = m.total ? ` ${Math.floor((100 * m.received) / m.total)}%` : '';
  if (m.error) return { note: m.error, bad: true };
  if (m.state === 'downloading') return { note: `Downloading${pct}${m.total ? ` of ${gigabytes(m.total)}` : ''}` };
  if (m.state === 'checking') return { note: 'Checking the file is complete and genuine' };
  if (m.state === 'installed') {
    if (e.model === m.id) {
      if (e.state === 'loading') return { note: 'Starting. Loading from an SD card can take a while' };
      if (e.state === 'ready') return { note: 'Running' };
      return { note: e.error, bad: true };
    }
    return { note: `Downloaded, ${gigabytes(m.size)}` };
  }
  return { note: m.received ? `Paused after ${gigabytes(m.received)}` : 'Not downloaded' };
}

function actions(m) {
  const running = ai.status.engine.model === m.id && ['loading', 'ready'].includes(ai.status.engine.state);
  if (m.state === 'downloading' || m.state === 'checking') return [['Cancel', `models/${m.id}/cancel`]];
  if (m.state === 'installed') {
    return [running ? ['Stop', 'engine/stop'] : ['Start', `models/${m.id}/start`, true], ['Delete', `models/${m.id}/delete`, false, true]];
  }
  const list = [[m.received ? 'Resume' : 'Download', `models/${m.id}/download`, true]];
  if (m.received) list.push(['Discard', `models/${m.id}/delete`]);
  return list;
}

// Rows are kept and updated in place, so keyboard focus survives each refresh.
const rows = new Map();
function modelRow(m) {
  let row = rows.get(m.id);
  if (!row) {
    const el = document.createElement('li');
    el.innerHTML = '<div><h3></h3><p class="about"></p><p class="state"></p><progress max="1" hidden></progress></div><div class="actions"></div>';
    el.querySelector('h3').textContent = m.name;
    el.querySelector('.about').textContent = [m.summary, m.license && `${m.license} licence.`].filter(Boolean).join(' ');
    row = { el, key: null };
    rows.set(m.id, row);
  }
  const { note, bad } = describe(m);
  const state = row.el.querySelector('.state');
  put(state, note);
  state.classList.toggle('bad', Boolean(bad));
  const bar = row.el.querySelector('progress');
  flag(bar, 'hidden', m.state !== 'downloading');
  if (m.total && !bar.hidden) bar.value = m.received / m.total;
  const wanted = actions(m);
  const key = JSON.stringify(wanted);
  if (key !== row.key) {
    row.key = key;
    row.el.querySelector('.actions').replaceChildren(...wanted.map(([label, path, primary, confirm]) => {
      const b = document.createElement('button');
      b.className = primary ? 'action' : 'plain';
      b.textContent = label;
      b.setAttribute('aria-label', `${label} ${m.name}`);
      b.onclick = () => {
        if (confirm && b.textContent === label) {
          b.textContent = 'Delete for good?';
          setTimeout(() => { b.textContent = label; }, 4000);
          return;
        }
        act(path);
      };
      return b;
    }));
  }
  return row.el;
}

function renderModels() {
  const s = ai.status;
  if (!s) {
    put($('engine'), 'The AI service is not responding.');
    $('list').replaceChildren();
    rows.clear();
    put($('space'), '');
    return;
  }
  const { state, model } = s.engine;
  put($('engine'), state === 'ready' ? `${modelName(model)} is running on this device.`
    : state === 'loading' ? `${modelName(model)} is starting.` : 'No model is running.');
  const wanted = s.models.map(modelRow);
  const list = $('list');
  if (wanted.length !== list.children.length || wanted.some((el, i) => list.children[i] !== el)) list.replaceChildren(...wanted);
  put($('space'), `${gigabytes(s.disk_free)} free on the SD card.`);
}

// ---- Chat

function bubble(role, text) {
  const el = document.createElement('div');
  el.className = `message ${role}`;
  el.textContent = text;
  $('log').append(el);
  $('chat').parentElement.scrollTop = 1e9;
  return el;
}

function renderChatState() {
  const state = ai.status?.engine.state;
  const ready = state === 'ready';
  flag($('welcome'), 'hidden', $('log').childElementCount > 0);
  flag($('clear'), 'hidden', !$('welcome').hidden);
  $('chat').classList.toggle('begun', $('welcome').hidden);
  if (!ai.abort && !ai.agentsWorking) core.set(!ai.status ? 'trouble' : ready ? 'ready' : state === 'loading' ? 'loading' : 'off');
  showIdeas(ready && !ai.agentsWorking);
  flag($('nomodel'), 'hidden', ready || state === 'loading' || ai.history.length > 0);
  const hint = ready && ai.agentsWorking ? 'Your agents are using the model. Pause them in Models to chat' : ready ? `Ask ${modelName(ai.status.engine.model)}` : state === 'loading' ? 'The model is starting' : 'No model is running. Simple orders still work';
  attr($('text'), 'placeholder', hint);
  put($('send'), ai.abort ? 'Stop' : 'Send');
  flag($('send'), 'disabled', false);
}

// Something to press for a first conversation. The first set needs a model that can act.
const ideas = {
  true: ['How hot is the Pi right now?', "What's in my Downloads folder?", 'Am I connected to the internet?'],
  false: ['Explain black holes in simple words', 'Give me three dinner ideas', 'Write a haiku about rain'],
};
function showIdeas(ready) {
  const box = $('ideas');
  flag(box, 'hidden', !ready || $('welcome').hidden);
  const kind = String(Boolean(ai.status?.engine.actions));
  if (box.hidden || box.dataset.kind === kind) return;
  box.dataset.kind = kind;
  box.replaceChildren(...ideas[kind].map((idea) => {
    const b = document.createElement('button');
    b.className = 'plain';
    b.textContent = idea;
    b.onclick = () => ask(idea);
    return b;
  }));
}

async function availableActions() {
  if (!ai.status?.engine.actions) return [];
  const { extensions } = await get('/v1/extensions');
  return extensions.flatMap((e) => e.capabilities).filter((c) => c.ai)
    .map(({ name, description, args }) => ({ name, description, args }));
}

// `record` is the result the model sees. It stays true if the change is undone later.
function showOutcome(result, record) {
  const el = bubble('outcome', '');
  const text = document.createElement('span');
  text.textContent = result.state === 'cancelled' ? 'Cancelled. Nothing was changed.' : result.message ?? 'Done.';
  el.append(text);
  if (ai.spoken) voice.say(text.textContent);
  if (result.can_undo) {
    el.append(undoButton(result.id, (undone) => {
      el.lastChild.remove();
      if (undone.state === 'done') record.content = JSON.stringify({ state: 'undone by the user', message: undone.message });
      showOutcome(undone, record);
    }));
  }
}

// Streams one reply. Returns its text, any suggested action, and how it ended.
async function stream(messages, actions) {
  const el = bubble('assistant waiting', messages.at(-1).role === 'tool' ? 'Reading the result' : 'Thinking');
  core.set('thinking');
  const out = { text: '', action: null, end: null, failure: null };
  const take = (event) => {
    if (event.done) out.end = event;
    if (event.action) out.action = event.action;
    if (event.text) {
      core.set('answering');
      core.pulse(0.25);
      const box = $('chat').parentElement;
      const following = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      out.text += event.text;
      if (ai.spoken) voice.along(out.text);
      el.className = 'message assistant';
      el.textContent = out.text;
      if (following) box.scrollTop = 1e9;
    }
  };
  try {
    await aiStream('chat', { messages, actions, spoken: ai.spoken }, ai.abort.signal, take);
    if (!out.end) out.failure = 'The reply stopped early.';
  } catch (e) {
    out.failure = e.name === 'AbortError' ? 'Stopped.' : e.message;
  }
  if (!out.text.trim()) el.remove();
  if (ai.spoken) voice.along(out.text, true);
  return out;
}

const MAX_LOOKUPS = 3;

async function ask(question, spoken = false) {
  ai.spoken = spoken;
  // Plain orders need no AI. The person gave them, so they run at once, and can be undone.
  if (await obey(question)) return;
  if (ai.status?.engine.state !== 'ready' || ai.agentsWorking) {
    const why = ai.agentsWorking ? 'Your agents are using the model. Ask me again when they are done.' : 'No model is running, so I can only take simple orders. Start one in Models.';
    bubble('user', question);
    bubble('note', why);
    if (spoken) voice.say(why);
    renderChatState();
    return;
  }
  const history = ai.history;   // New chat replaces this list, which marks this reply as unwanted.
  const unwanted = () => ai.history !== history;
  bubble('user', question);
  ai.abort = new AbortController();
  renderChatState();
  const turn = [{ role: 'user', content: question }];
  let reply;
  try {
    const actions = await availableActions();
    for (let step = 0; ; step += 1) {
      // After a few lookups the model has to answer with what it knows.
      reply = await stream([...history, ...turn], step < MAX_LOOKUPS ? actions : []);
      if (unwanted() || reply.failure || !reply.action) break;
      const { name, args } = reply.action;
      let result;
      try {
        result = await perform(name, args, 'ai', 'The AI');
      } catch (e) {
        result = { state: 'failed', message: e.message };
      }
      if (unwanted()) break;
      if (result.result === undefined && result.state !== 'failed') {
        // Taurus OS reports a change itself, so the model cannot misreport it. The model gets the
        // same facts as a function result: prose here would teach it to imitate such reports.
        const record = { role: 'tool', content: JSON.stringify({ state: result.state, message: result.message ?? 'Nothing was changed.' }) };
        turn.push({ role: 'assistant', content: reply.text, action: { name, args } }, record);
        showOutcome(result, record);
        reply = { settled: true };
        break;
      }
      turn.push({ role: 'assistant', content: reply.text, action: { name, args } },
        { role: 'tool', content: JSON.stringify(result.result ?? { error: result.message }) });
      if (result.state === 'done') bubble('note', `Checked: ${result.title}`);
      else if (result.id) showOutcome(result);
    }
  } catch (e) {
    reply = { text: '', failure: e.message };
  }
  ai.abort = null;
  if (unwanted()) {
    renderChatState();
    return;
  }
  // Keep a turn only if it was answered, so the model always sees a proper exchange.
  if (reply.settled) ai.history.push(...turn);
  else if (reply.text.trim()) ai.history.push(...turn, { role: 'assistant', content: reply.text });
  if (spoken && reply.failure && reply.failure !== 'Stopped.') voice.say(reply.failure);
  if (reply.failure || reply.end?.cut_short) bubble('note', reply.failure ?? 'The reply reached its length limit. Ask the model to continue.');
  else if (reply.end?.tokens_per_second) bubble('note', `${reply.end.tokens_per_second.toFixed(1)} tokens per second`);
  await refreshAi();
}

$('ask').onsubmit = (e) => {
  e.preventDefault();
  if (ai.abort) { ai.abort.abort(); return; }
  const question = $('text').value.trim();
  if (!question || $('send').disabled) return;
  $('text').value = '';
  $('text').style.height = '';
  ask(question);
};
$('text').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!ai.abort) $('ask').requestSubmit();
  }
};
$('text').oninput = (e) => {
  core.pulse(0.15);
  e.target.style.height = '';
  e.target.style.height = `${Math.min(e.target.scrollHeight + 2, 160)}px`;
};
$('clear').onclick = () => {
  ai.abort?.abort();
  ai.history = [];
  $('log').replaceChildren();
  renderChatState();
  $('text').focus();
};
$('gomodels').onclick = () => openView('models');

// Start typing anywhere in Chat.
document.addEventListener('keydown', (e) => {
  if (ai.view !== 'chat' || e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.key === ' ') return;
  if (document.activeElement === document.body && !document.querySelector('dialog[open], :popover-open')) $('text').focus();
});

document.addEventListener('view', (e) => {
  ai.view = e.detail;
  if (ai.view === 'chat' || ai.view === 'models') refreshAi();
  if (ai.view === 'chat') $('text').focus();
});
setInterval(() => { if ((ai.view === 'chat' || ai.view === 'models') && !ai.abort) refreshAi(); }, 1000);
