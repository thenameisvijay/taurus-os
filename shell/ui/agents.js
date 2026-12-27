'use strict';
// The master agent and its helpers. The person starts, steers and stops everything here. The AI
// only ever suggests: each action goes through the core service, which asks before any change.

const team = {
  mission: null,   // The task being planned, run or shown. Lives only in this page.
  last: {},        // agent id -> how its latest task ended
  waiting: {},     // agent id -> what it is asking the person
};

const agentList = () => ai.status?.agents ?? [];
const agentName = (id) => agentList().find((a) => a.id === id)?.name ?? `an agent that was deleted (${visible(id)})`;
const STATES = { waiting: 'Not started', working: 'Working', asking: 'Waiting for your answer', done: 'Done', declined: 'You said no', failed: 'Did not work', skipped: 'Skipped' };
const RESULT_SHOWN_TO_NEXT = 600;

function teamError(text) {
  $('agenterror').hidden = !text;
  $('agenterror').textContent = text ?? '';
}

/** Marks the model as in use, so Chat does not try to use it at the same time. */
function setWorking(on) {
  ai.agentsWorking = on;
  if (on) core.set('thinking');
  renderChatState();
}

// ---- Running a mission

/** Waits while the person has paused the mission or Chat is using the model. False once stopped. */
async function clearToGo(m) {
  while (!m.stopped && (m.paused || ai.abort)) {
    if (ai.agentsWorking) setWorking(false);
    m.note = m.paused ? 'Paused' : 'Waiting for the chat reply';
    renderMission();
    await new Promise((r) => { m.wake = r; setTimeout(r, 400); });
  }
  if (m.stopped) return false;
  m.note = '';
  setWorking(true);
  renderMission();
  return true;
}

async function modelCall(m, path, body, take) {
  m.abort = new AbortController();
  try {
    await aiStream(path, body, m.abort.signal, take);
  } finally {
    m.abort = null;
  }
}

async function makePlan(goal) {
  const m = { goal, phase: 'planning', steps: [] };
  team.mission = m;
  teamError(null);
  renderMission();
  try {
    if (!await clearToGo(m)) return;
    await modelCall(m, 'plan', { task: goal }, (e) => { if (e.plan) m.steps = e.plan.map((s) => ({ ...s, state: 'waiting' })); });
    if (m.stopped) return;
    if (!m.steps.length) throw new Error('The plan stopped early. Try again.');
    m.phase = 'review';
  } catch (e) {
    if (m.stopped) return;
    team.mission = null;
    $('goal').value = goal;
    teamError(e.message);
  } finally {
    setWorking(false);
    renderMission();
  }
}

async function runMission(m) {
  m.steps = m.steps.filter((s) => s.task.trim());
  if (!m.steps.length) { teamError('Write a task for at least one step.'); return; }
  teamError(null);
  m.phase = 'running';
  try {
    for (const step of m.steps) {
      for (;;) {
        if (!await clearToGo(m)) return;
        await runStep(m, step);
        if (m.stopped) return;
        team.last[step.agent] = `${step.task} (${STATES[step.state].toLowerCase()})`;
        if (step.state === 'done') break;
        if (m.byVoice) break;   // Nobody may be at the screen. What went wrong is said at the end instead.
        // A person decides what happens after a refusal or a problem, not the AI.
        setWorking(false);
        m.phase = 'stuck';
        renderMission();
        const choice = await new Promise((r) => { m.decide = r; });
        m.decide = null;
        if (m.stopped) return;
        m.phase = 'running';
        if (choice === 'skip') { step.state = 'skipped'; break; }
      }
    }
    report(m);
    m.phase = 'done';
  } finally {
    setWorking(false);
    renderMission();
  }
}

/** One agent does one task. It may look things up a few times, and ends with an answer or a change. */
async function runStep(m, step) {
  Object.assign(step, { state: 'working', result: '', undo: null });
  renderMission();
  const agent = agentList().find((a) => a.id === step.agent);
  const end = (state, result) => { step.state = state; step.result = result; renderMission(); };
  if (!agent) return end('failed', 'This agent was deleted.');
  if (!agent.enabled) return end('failed', `${agent.name} is switched off.`);
  if (agent.actions.length && !ai.status.engine.actions) return end('failed', 'The running model can only chat. Start one that can suggest actions.');
  const before = m.steps.filter((s) => s !== step && s.state === 'done' && s.result)
    .map((s) => `- ${agentName(s.agent)}: ${s.result.slice(0, RESULT_SHOWN_TO_NEXT)}`);
  const messages = [{ role: 'user', content: before.length ? `${step.task}\n\nResults of earlier steps, for information:\n${before.join('\n')}` : step.task }];
  try {
    const usable = (await availableActions()).filter((a) => agent.actions.includes(a.name));
    for (let look = 0; ; look += 1) {
      let text = '', action = null, finished = false;
      await modelCall(m, 'chat', { messages, agent: agent.id, actions: look < MAX_LOOKUPS ? usable : [] }, (e) => {
        if (e.done) finished = true;
        if (e.action) action = e.action;
        if (e.text) { text += e.text; step.result = text; core.pulse(0.25); if (step.show) put(step.show, text); }
      });
      if (!finished) throw new Error('The reply stopped early.');
      if (!action) return text.trim() ? end('done', text.trim()) : end('failed', 'The agent gave no answer.');
      if (!agent.actions.includes(action.name)) throw new Error('The agent asked for something it may not use.');
      if (!await clearToGo(m)) return undefined;
      const outcome = await suggest(m, step, agent, action);
      if (m.stopped) return undefined;
      if (outcome.result === undefined) {
        if (outcome.state === 'cancelled') return end('declined', 'Nothing was changed.');
        if (outcome.state !== 'done') return end('failed', outcome.message);
        step.undo = outcome.can_undo ? outcome.id : null;
        return end('done', outcome.message ?? 'Done.');
      }
      messages.push({ role: 'assistant', content: text, action }, { role: 'tool', content: JSON.stringify(outcome.result) });
      step.result = `Checked: ${outcome.title}`;
      renderMission();
      if (!await clearToGo(m)) return undefined;
    }
  } catch (e) {
    return m.stopped ? undefined : end('failed', m.switchedOff ? `${agent.name} was switched off.` : e.message);
  } finally {
    m.switchedOff = false;
  }
}

async function suggest(m, step, agent, action) {
  const reads = capabilities.get(action.name)?.risk === 'read';
  if (!reads) {
    step.state = 'asking';
    m.asking = true;
    team.waiting[agent.id] = capabilities.get(action.name)?.title ?? action.name;
    renderMission();
  }
  try {
    return await perform(action.name, action.args, `agent:${agent.id}`, agent.name);
  } finally {
    m.asking = false;
    delete team.waiting[agent.id];
    if (!m.stopped) step.state = 'working';
  }
}

/** Written here from the facts. The small model was tried, and reported a refused step as done. */
function report(m) {
  const count = (state) => m.steps.filter((s) => s.state === state).length;
  const done = count('done'), skipped = m.steps.length - done;
  if (m.steps.length > 1) m.report = `${done} of ${m.steps.length} steps done${skipped ? `, ${skipped} skipped` : ''}. The results are above.`;
}

function stopMission(m) {
  m.stopped = true;
  for (const s of m.steps) if (['working', 'asking'].includes(s.state)) Object.assign(s, { state: 'skipped', result: 'Stopped by you.' });
  if (m.asking) $('approval').close();
  m.abort?.abort();
  m.decide?.('stop');
  m.wake?.();
  if (m.phase === 'planning') { team.mission = null; $('goal').value = m.goal; } else m.phase = 'done';
  setWorking(false);
  renderMission();
}

// ---- Showing the mission

const PHASES = { planning: 'Making a plan', review: 'Check the plan, then start', stuck: 'Waiting for you to decide' };

function masterState(m) {
  if (!m) return 'Ready';
  if (m.phase === 'done') return m.stopped ? 'Stopped' : 'Finished';
  if (m.paused && m.phase === 'running') return m.note === 'Paused' ? 'Paused' : 'Pausing after this reply';
  if (m.looking) return 'Agents are looking around';
  const at = m.steps.findIndex((s) => ['working', 'asking'].includes(s.state));
  return m.note || PHASES[m.phase] || `Running step ${Math.max(at, 0) + 1} of ${m.steps.length}`;
}

function missionKeys(m) {
  const stop = ['Stop', 'plain', () => stopMission(m)];
  if (m.looking && m.phase === 'running') return [stop];
  const clear = () => { team.mission = null; teamError(null); renderMission(); $('goal').focus(); };
  if (m.phase === 'planning') return [stop];
  if (m.phase === 'review') {
    return [['Start', 'action', () => runMission(m)],
      ['Add a step', 'plain', () => { m.steps.push({ agent: agentList().find((a) => a.enabled)?.id, task: '', state: 'waiting' }); renderMission(); $('steps').lastChild.querySelector('input').focus(); }],
      ['Discard', 'plain', clear]];
  }
  if (m.phase === 'running') return [m.paused ? ['Resume', 'action', () => { m.paused = false; m.wake?.(); renderMission(); }] : ['Pause', 'plain', () => { m.paused = true; renderMission(); }], stop];
  if (m.phase === 'stuck') return [['Try again', 'action', () => m.decide('retry')], ['Skip this step', 'plain', () => m.decide('skip')], stop];
  return [['New task', 'action', clear]];
}

function editableStep(m, step) {
  const li = document.createElement('li'), row = document.createElement('div');
  row.className = 'edit';
  const who = document.createElement('select');
  who.setAttribute('aria-label', 'Agent');
  who.append(...agentList().filter((a) => a.enabled || a.id === step.agent).map((a) => new Option(a.name, a.id, false, a.id === step.agent)));
  who.onchange = () => { step.agent = who.value; renderAgents(); };
  const what = document.createElement('input');
  what.value = step.task;
  what.maxLength = 500;
  what.placeholder = 'What should it do?';
  what.setAttribute('aria-label', 'Task');
  what.oninput = () => { step.task = what.value; };
  what.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) runMission(m); };
  row.append(who, what, button('Remove', 'plain', () => {
    m.steps.splice(m.steps.indexOf(step), 1);
    if (!m.steps.length) team.mission = null;
    renderMission();
  }));
  li.append(row);
  return li;
}

function runningStep(step) {
  const li = document.createElement('li'), who = document.createElement('p'), name = document.createElement('span'), state = document.createElement('span');
  li.classList.toggle('now', ['working', 'asking'].includes(step.state));
  who.className = 'who';
  name.textContent = agentName(step.agent);
  state.textContent = STATES[step.state];
  state.classList.toggle('bad', step.state === 'failed');
  who.append(name, state);
  const task = document.createElement('p');
  task.textContent = step.task;
  step.show = document.createElement('p');
  step.show.className = 'result';
  step.show.textContent = step.result ?? '';
  li.append(who, task, step.show);
  if (step.undo) {
    li.append(undoButton(step.undo, (undone) => {
      step.result = undone.state === 'done' ? `Undone. ${undone.message ?? ''}` : undone.message;
      if (undone.state === 'done') step.undo = null;
      renderMission();
    }));
  }
  return li;
}

function renderMission() {
  const m = team.mission;
  put($('masterstate'), masterState(m));
  flag($('mission'), 'hidden', Boolean(m));
  flag($('goaltext'), 'hidden', !m?.goal);
  put($('goaltext'), m?.goal ?? '');
  flag($('steps'), 'hidden', !m?.steps.length);
  $('steps').replaceChildren(...(m?.steps ?? []).map((s) => (m.phase === 'review' ? editableStep(m, s) : runningStep(s))));
  flag($('report'), 'hidden', !m?.report);
  put($('report'), m?.report ?? '');
  flag($('missionkeys'), 'hidden', !m);
  const keys = m ? missionKeys(m) : [];
  const key = JSON.stringify([m?.phase, ...keys.map((k) => k[0])]);
  if ($('missionkeys').dataset.key !== key) {
    // Buttons stay in place while a step runs, so a click is never lost.
    $('missionkeys').dataset.key = key;
    $('missionkeys').replaceChildren(...keys.map(([text, kind, go]) => button(text, kind, go)));
  }
  renderAgents();
}

// ---- The agents themselves

function doing(a) {
  if (team.waiting[a.id]) return `Waiting for your answer: ${team.waiting[a.id]}`;
  const m = team.mission, step = m?.steps.find((s) => s.agent === a.id && s.state === 'working');
  if (step) return `Working on: ${step.task}`;
  if (!a.enabled) return 'Switched off';
  const next = m && m.phase !== 'done' && m.steps.find((s) => s.agent === a.id && s.state === 'waiting' && s.task);
  if (next) return `Next: ${next.task}`;
  return team.last[a.id] ? `Ready. Last: ${team.last[a.id]}` : 'Ready';
}

const agentRows = new Map();
function agentRow(a) {
  let row = agentRows.get(a.id);
  if (!row) {
    const el = document.createElement('li');
    el.innerHTML = '<div><h3></h3><p class="about"></p><p class="state"></p></div><div class="actions"></div>';
    const id = `agent-${a.id}`;
    el.querySelector('h3').id = id;
    const power = button('', 'switch', () => switchAgent(row.agent));
    power.setAttribute('role', 'switch');
    power.setAttribute('aria-labelledby', id);
    const remove = button('Delete', 'plain', () => {
      if (remove.textContent === 'Delete') {
        remove.textContent = 'Delete for good?';
        setTimeout(() => { remove.textContent = 'Delete'; }, 4000);
      } else changeTeam(`agents/${row.agent.id}/delete`);
    });
    const give = button('Give a task', 'plain', () => giveTask(row.agent));
    const edit = button('Edit', 'plain', () => openEditor(row.agent));
    for (const b of [give, edit, remove]) b.setAttribute('aria-describedby', id);
    el.querySelector('.actions').append(give, edit, remove, power);
    row = { el, give, remove, power };
    agentRows.set(a.id, row);
  }
  row.agent = a;
  const working = team.mission?.steps.some((s) => s.agent === a.id && ['working', 'asking'].includes(s.state));
  put(row.el.querySelector('h3'), a.name);
  put(row.el.querySelector('.about'), a.job);
  put(row.el.querySelector('.state'), doing(a));
  attr(row.el, 'class', working ? 'working' : a.enabled ? '' : 'off');
  attr(row.power, 'aria-checked', String(a.enabled));
  flag(row.give, 'disabled', !a.enabled || Boolean(team.mission && !['done', 'review'].includes(team.mission.phase)));
  flag(row.remove, 'disabled', Boolean(working));
  return row.el;
}

function renderAgents() {
  const wanted = agentList().map(agentRow);
  for (const id of agentRows.keys()) if (!agentList().some((a) => a.id === id)) agentRows.delete(id);
  const list = $('agentlist');
  if (wanted.length !== list.children.length || wanted.some((el, i) => list.children[i] !== el)) list.replaceChildren(...wanted);
  flag($('makeplan'), 'disabled', ai.status?.engine.state !== 'ready');
  attr($('goal'), 'placeholder', ai.status?.engine.state === 'ready' ? 'What should your agents do?' : 'Start a model first, then say what your agents should do');
}

/** Puts one agent to work without the master agent planning first. */
function giveTask(a) {
  const step = { agent: a.id, task: '', state: 'waiting' };
  if (team.mission?.phase === 'review') team.mission.steps.push(step);
  else team.mission = { goal: '', phase: 'review', steps: [step] };
  teamError(null);
  renderMission();
  $('steps').lastChild.querySelector('input').focus();
}

async function changeTeam(path, body) {
  teamError(null);
  try {
    ai.status = await aiPost(path, body);
  } catch (e) {
    teamError(e.message);
  }
  renderMission();
}

async function switchAgent(a) {
  const m = team.mission, on = !a.enabled;
  if (!on && m?.steps.some((s) => s.agent === a.id && ['working', 'asking'].includes(s.state))) {
    m.switchedOff = true;
    if (m.asking) $('approval').close();
    m.abort?.abort();
  }
  await changeTeam('agents/save', { ...a, enabled: on });
}

// ---- Creating and changing an agent

const capabilities = new Map();   // Everything the AI may use at all, by name.
async function loadCapabilities() {
  const { extensions } = await get('/v1/extensions');
  capabilities.clear();
  for (const c of extensions.flatMap((e) => e.capabilities)) if (c.ai) capabilities.set(c.name, c);
}

const editor = { agent: null, abort: null };

function editNote(text, bad) {
  $('editnote').textContent = text ?? '';
  $('editnote').classList.toggle('bad', Boolean(bad));
}

function fillEditor({ name, job, actions }) {
  $('editname').value = name;
  $('editjob').value = job;
  for (const box of $('editactions').querySelectorAll('input')) box.checked = actions.includes(box.value);
}

async function openEditor(a) {
  editor.agent = a ?? null;
  try {
    await loadCapabilities();
  } catch (e) {
    teamError(e.message);
    return;
  }
  $('edittitle').textContent = a ? `Edit ${a.name}` : 'New agent';
  $('draftpart').hidden = Boolean(a);
  $('draftwish').value = '';
  $('draft').disabled = ai.status?.engine.state !== 'ready';
  $('editactions').replaceChildren(...[...capabilities.values()].map((c) => {
    const row = document.createElement('label'), box = document.createElement('input'), text = document.createElement('span'), note = document.createElement('small');
    box.type = 'checkbox';
    box.value = c.name;
    text.textContent = c.title || c.name;
    note.textContent = c.risk === 'read' ? 'Only looks' : 'Asks you first';
    row.append(box, text, note);
    return row;
  }));
  fillEditor(a ?? { name: '', job: '', actions: [] });
  editNote('');
  $('agentedit').showModal();
  (a ? $('editname') : $('draftwish')).focus();
}

$('draft').onclick = async () => {
  if (editor.abort) { editor.abort.abort(); return; }
  if (ai.abort || ai.agentsWorking) { editNote('The model is busy with another reply. Wait for it, or fill this in yourself.', true); return; }
  editor.abort = new AbortController();
  $('draft').textContent = 'Stop';
  editNote('Writing a suggestion for you to check');
  setWorking(true);
  try {
    let draft = null;
    await aiStream('agents/draft', { description: $('draftwish').value, actions: await availableActions() }, editor.abort.signal, (e) => { draft = e.draft ?? draft; });
    if (!draft) throw new Error('The suggestion stopped early. Try again.');
    fillEditor(draft);
    editNote('Check this suggestion, change what you like, then save.');
  } catch (e) {
    editNote(e.name === 'AbortError' ? 'Stopped.' : e.message, e.name !== 'AbortError');
  }
  editor.abort = null;
  $('draft').textContent = 'Fill in with AI';
  setWorking(false);
};

$('editform').onsubmit = async (e) => {
  e.preventDefault();
  const a = editor.agent;
  try {
    ai.status = await aiPost('agents/save', {
      ...(a ? { id: a.id } : {}), name: $('editname').value, job: $('editjob').value, enabled: a ? agentList().find((x) => x.id === a.id)?.enabled ?? true : true,
      actions: [...$('editactions').querySelectorAll('input:checked')].map((b) => b.value),
    });
    $('agentedit').close();
  } catch (error) {
    editNote(error.message, true);
  }
  renderAgents();
};
$('editcancel').onclick = () => $('agentedit').close();
$('agentedit').addEventListener('close', () => editor.abort?.abort());
$('newagent').onclick = () => openEditor();

$('mission').onsubmit = (e) => {
  e.preventDefault();
  const goal = $('goal').value.trim();
  if (!goal || $('makeplan').disabled) return;
  $('goal').value = '';
  makePlan(goal);
};
$('goal').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('mission').requestSubmit(); }
};

loadCapabilities().catch(() => {});   // Read again whenever the editor opens.
renderMission();
