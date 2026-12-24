'use strict';
// Chat and Models. The conversation lives only in this page: it is never written to the card.

const ai = { status: null, history: [], abort: null, view: 'home' };

async function aiPost(path, body) {
  const r = await fetch(`/v1/ai/${path}`, { method: 'POST', headers: { 'X-AIOS-Client': 'desktop' }, body: JSON.stringify(body ?? {}) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error.message);
  return data;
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
  state.textContent = note;
  state.classList.toggle('bad', Boolean(bad));
  const bar = row.el.querySelector('progress');
  bar.hidden = m.state !== 'downloading';
  if (m.total) bar.value = m.received / m.total;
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
    $('engine').textContent = 'The AI service is not responding.';
    $('list').replaceChildren();
    rows.clear();
    $('space').textContent = '';
    return;
  }
  const { state, model } = s.engine;
  $('engine').textContent = state === 'ready' ? `${modelName(model)} is running on this device.`
    : state === 'loading' ? `${modelName(model)} is starting.` : 'No model is running.';
  const wanted = s.models.map(modelRow);
  const list = $('list');
  if (wanted.length !== list.children.length || wanted.some((el, i) => list.children[i] !== el)) list.replaceChildren(...wanted);
  $('space').textContent = `${gigabytes(s.disk_free)} free on the SD card.`;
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
  $('nomodel').hidden = ready || state === 'loading' || ai.history.length > 0;
  $('text').placeholder = ready ? `Ask ${modelName(ai.status.engine.model)}` : state === 'loading' ? 'The model is starting' : 'No model is running';
  $('send').textContent = ai.abort ? 'Stop' : 'Send';
  $('send').disabled = !ai.abort && !ready;
}

async function ask(question) {
  const history = ai.history;   // New chat replaces this list, which marks this reply as unwanted.
  bubble('user', question);
  const messages = [...ai.history, { role: 'user', content: question }];
  const el = bubble('assistant waiting', 'Thinking');
  ai.abort = new AbortController();
  renderChatState();
  let answer = '';
  let end = null;
  let failure = null;
  const take = (line) => {
    if (!line) return;
    const event = JSON.parse(line);
    if (event.error) failure = event.error.message;
    if (event.done) end = event;
    if (event.text) {
      const box = $('chat').parentElement;
      const following = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      answer += event.text;
      el.className = 'message assistant';
      el.textContent = answer;
      if (following) box.scrollTop = 1e9;
    }
  };
  try {
    const r = await fetch('/v1/ai/chat', {
      method: 'POST', headers: { 'X-AIOS-Client': 'desktop' }, body: JSON.stringify({ messages }), signal: ai.abort.signal,
    });
    if (!r.ok) throw new Error((await r.json()).error.message);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
      rest = lines.pop();
      lines.forEach(take);
    }
    if (!end && !failure) failure = 'The reply stopped early.';
  } catch (e) {
    failure = e.name === 'AbortError' ? 'Stopped.' : e.message;
  }
  ai.abort = null;
  if (ai.history !== history) {
    renderChatState();
    return;
  }
  // Keep a turn only if it has both sides, so the model always sees a proper exchange.
  if (answer) ai.history.push({ role: 'user', content: question }, { role: 'assistant', content: answer });
  else el.remove();
  if (failure || end?.cut_short) bubble('note', failure ?? 'The reply reached its length limit. Ask the model to continue.');
  else if (end?.tokens_per_second) bubble('note', `${end.tokens_per_second.toFixed(1)} tokens per second`);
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

document.addEventListener('view', (e) => {
  ai.view = e.detail;
  if (ai.view === 'chat' || ai.view === 'models') refreshAi();
  if (ai.view === 'chat') $('text').focus();
});
setInterval(() => { if ((ai.view === 'chat' || ai.view === 'models') && !ai.abort) refreshAi(); }, 1000);
