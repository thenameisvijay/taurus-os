'use strict';
// Asking for approval, undoing, and the Activity screen. The core service enforces all of
// this; the desktop only asks the question and passes on the answer.

async function actionPost(path, body) {
  const r = await fetch(`/v1/actions${path}`, { method: 'POST', headers: { 'X-Taurus-Client': 'desktop' }, body: JSON.stringify(body ?? {}) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error.message);
  return data;
}

// Invisible and direction-changing characters are spelled out, so a name cannot disguise itself.
const visible = (s) => String(s).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
const plain = (v) => (v === true ? 'Yes' : v === false ? 'No' : visible(v));
const label = (k) => { const s = k.replaceAll('_', ' '); return s[0].toUpperCase() + s.slice(1); };

/** An argument in words. By convention, a yes/no argument called "on" is a switch. */
function describeArg(k, v) {
  if (k === 'on' && typeof v === 'boolean') return ['Switch to', v ? 'On' : 'Off'];
  return [label(k), plain(v)];
}

// Requests are asked one at a time, in order.
let asking = Promise.resolve();
function askApproval(request, who, byAi) {
  const turn = asking.then(() => new Promise((resolve) => {
    const box = $('approval');
    $('appwho').textContent = who ? `${who} wants to:` : 'You asked to:';
    $('apptitle').textContent = request.title;
    $('appargs').replaceChildren(...Object.entries(request.args).map(([k, v]) => {
      const [name, value] = describeArg(k, v);
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = name;
      dd.textContent = value;
      row.append(dt, dd);
      return row;
    }));
    $('appwhy').textContent = request.undoable ? 'You can undo this afterwards.' : 'This cannot be undone.';
    box.classList.toggle('danger', !request.undoable);
    let answer = false;
    // A moment's delay, so a key or click meant for something else cannot approve.
    $('appyes').disabled = true;
    setTimeout(() => { $('appyes').disabled = false; }, 700);
    $('appyes').onclick = () => { answer = true; box.close(); };
    $('appno').onclick = () => box.close();
    box.onclose = () => resolve(answer);
    const before = core.state;
    if (byAi) core.set('asking');
    box.addEventListener('close', () => { if (core.state === 'asking') core.set(before); }, { once: true });
    box.showModal();
    $('appno').focus();
    voice.askAloud(request, byAi);
  }));
  asking = turn.catch(() => {});
  return turn;
}

const isAi = (source) => source === 'ai' || source.startsWith('agent:');

/** Reads at once; asks first for anything else. Resolves to the outcome, or throws. */
async function perform(capability, args, source, who) {
  const request = await actionPost('', { capability, args: args ?? {}, source });
  if (request.state !== 'needs_approval') return request;
  if (await askApproval(request, who, isAi(source))) return actionPost(`/${request.id}/approve`);
  return actionPost(`/${request.id}/cancel`);
}

/** For a control the person just pressed, which is itself the approval. */
async function performNow(capability, args) {
  const request = await actionPost('', { capability, args: args ?? {}, source: 'desktop' });
  const outcome = request.state === 'needs_approval' ? await actionPost(`/${request.id}/approve`) : request;
  if (outcome.state !== 'done') throw new Error(outcome.message);
  return outcome;
}

function undoButton(id, after) {
  const b = document.createElement('button');
  b.className = 'plain';
  b.textContent = 'Undo';
  b.onclick = async () => {
    b.disabled = true;
    try {
      after(await actionPost(`/${id}/undo`));
    } catch (e) {
      after({ state: 'failed', message: e.message });
    }
  };
  return b;
}

const outcomes = {
  cancelled: () => 'Cancelled. Nothing was changed.',
  interrupted: (e) => e.message,
  running: () => 'Running now.',
  failed: (e) => e.message,
  done: (e) => (e.undone ? `${e.message ?? 'Done.'} Later undone.` : e.message ?? 'Done.'),
};

function eventRow(e) {
  const li = document.createElement('li');
  li.classList.toggle('byai', isAi(e.source));
  const text = document.createElement('div');
  const h = document.createElement('h3');
  h.textContent = e.title;
  const about = document.createElement('p');
  about.className = 'about';
  const who = e.source === 'ai' ? 'Suggested by the AI' : e.source.startsWith('agent:') ? `Suggested by ${agentName(e.source.slice(6))}` : e.source.startsWith('panel:') ? `Asked for by ${e.source.slice(6)}` : 'By you';
  const details = Object.entries(e.args).map(([k, v]) => describeArg(k, v).join(': ')).join(', ');
  about.textContent = [localTime(new Date(e.time_ms), { dateStyle: 'medium', timeStyle: 'short' }), who, details].filter(Boolean).join('. ');
  const state = document.createElement('p');
  state.className = `state${['failed', 'interrupted'].includes(e.state) ? ' bad' : ''}`;
  state.textContent = e.risk === 'read' && e.state === 'done' ? 'Looked, changed nothing.' : outcomes[e.state]?.(e) ?? e.state;
  text.append(h, about, state);
  li.append(text);
  if (e.can_undo) {
    li.append(undoButton(e.id, (result) => {
      $('activityerror').hidden = result.state === 'done';
      $('activityerror').textContent = result.message ?? '';
      refreshActivity();
    }));
  }
  return li;
}

async function refreshActivity() {
  try {
    const { actions } = await get('/v1/actions');
    $('events').replaceChildren(...actions.map(eventRow));
    if (!actions.length) {
      const li = document.createElement('li');
      li.textContent = 'Nothing yet. Ask the AI in Chat to do something, such as “Turn off Bluetooth”.';
      $('events').append(li);
    }
  } catch {
    $('activityerror').hidden = false;
    $('activityerror').textContent = 'The activity log could not be read.';
  }
}

document.addEventListener('view', (e) => {
  if (e.detail !== 'activity') return;
  $('activityerror').hidden = true;
  refreshActivity();
});
