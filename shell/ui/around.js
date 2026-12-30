'use strict';
// "Find the devices around me." The master agent sends the right agents out at the same time, reads
// their list aloud, and connects what the person then asks for. No model is needed, so it takes only
// as long as the search itself. Looking changes nothing; connecting happens on the person's word.

const around = { list: [], busy: false };   // In the order it was read out, so "the second one" means something.

const SEARCHES = {
  home: { capability: 'home.find', task: 'Look for smart plugs, switches and lights', name: 'smart device' },
  bluetooth: { capability: 'bluetooth.list', agent: 'network', task: 'Look for Bluetooth devices', name: 'Bluetooth device' },
};
const READ_OUT = 6;   // Longer lists are read from the screen faster than they are heard.

const andList = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

async function lookAround(text, kinds) {
  bubble('user', text);
  $('welcome').hidden = true;
  const tell = (t) => { bubble('note', t); if (ai.spoken) voice.say(t); };
  if (around.busy) { tell('I am still looking.'); return; }
  around.busy = true;
  const waiting = bubble('assistant waiting', 'Your agents are looking around');
  if (ai.spoken) voice.say('Looking around. This takes about ten seconds.');
  const steps = kinds.map((k) => ({ agent: SEARCHES[k].agent ?? k, task: SEARCHES[k].task, state: 'working', kind: k, found: [] }));
  // Shown in Models like any other task, unless the person has one there already.
  const m = { goal: text, phase: 'running', steps, looking: true };
  if (!team.mission || team.mission.phase === 'done') team.mission = m;
  core.set('thinking');
  renderMission();
  await Promise.all(steps.map(async (step) => {
    const agent = agentList().find((a) => a.id === step.agent);
    const end = (state, result) => {
      if (m.stopped) return;
      Object.assign(step, { state, result });
      team.last[step.agent] = `${step.task} (${STATES[state].toLowerCase()})`;
      renderMission();
    };
    // Switching an agent off is the person's say, and holds here too. The AI service may not be running at all.
    if (agent && !agent.enabled) { end('failed', `${agent.name} is switched off.`); return; }
    try {
      const found = await performNow(SEARCHES[step.kind].capability, {});
      step.found = found.result.devices ?? [];
      step.notes = (found.result.notes ?? []).filter((n) => !/something first/.test(n));
      end('done', step.found.map((d) => d.name).join(', ') || 'Nothing found.');
    } catch (e) {
      end('failed', e.message);
    }
  }));
  around.busy = false;
  waiting.remove();
  m.phase = 'done';
  renderMission();
  renderChatState();
  if (m.stopped) { tell('Stopped looking.'); return; }
  tellFound(steps);
}

function tellFound(steps) {
  const lines = [];
  around.list = [];
  for (const { kind, state, result, found, notes } of steps) {
    if (state !== 'done') { lines.push(result); continue; }
    const linked = (d) => (kind === 'home' ? d.added : d.connected);
    // What can be connected comes first, so its numbers are the ones a person will say.
    around.list.push(...found.filter((d) => !linked(d)).map((d) => (kind === 'home' ? { id: d.id, name: d.name, kind: d.kind, needs: d.needs } : { address: d.address, name: d.name, kind: '' })));
    const names = found.slice(0, READ_OUT).map((d) => `${visible(d.name)}${linked(d) ? ', already connected' : ''}`);
    if (found.length > READ_OUT) names.push(`${found.length - READ_OUT} more on the screen`);
    lines.push(found.length ? `${found.length} ${SEARCHES[kind].name}${found.length === 1 ? '' : 's'}: ${names.join('; ')}.` : `No ${SEARCHES[kind].name}s.`, ...notes);
  }
  const stuck = around.list.filter((d) => d.needs), free = around.list.filter((d) => !d.needs);
  lines.push(...[...new Set(stuck.map((d) => d.needs))].slice(0, 3));
  if (stuck.length > 3) lines.push('Smart home shows what the others need.');
  const question = free.length === 1 ? `Shall I connect ${visible(free[0].name)}?` : free.length ? 'Which one should I connect?' : '';

  const box = bubble('found', '');
  const said = document.createElement('p');
  said.textContent = lines.join(' ');
  box.append(said);
  if (around.list.length) {
    const ol = document.createElement('ol');
    for (const d of around.list) {
      const li = document.createElement('li'), name = document.createElement('span');
      name.textContent = visible(d.name);
      li.append(name, d.needs ? button('Set up', 'plain', () => openView('home')) : button('Connect', 'plain', async (e) => {
        e.target.disabled = true;
        ai.spoken = false;
        await carryOut([d.id ? { capability: 'home.connect', args: { device: d.id } } : { capability: 'bluetooth.connect', args: { address: d.address } }]);
        e.target.disabled = false;
      }));
      ol.append(li);
    }
    box.append(ol);
  }
  $('chat').parentElement.scrollTop = 1e9;
  if (!ai.spoken) return;
  const join = (d) => (d.id ? { capability: 'home.connect', args: { device: d.id } } : { capability: 'bluetooth.connect', args: { address: d.address } });
  if (question) voice.whichOne([...lines, question].join(' '), around.list, free.length === 1 ? [join(free[0])] : null);
  else voice.say(lines.join(' '));
}

/** The list as last read out, without what has been connected since. Without a list, what the services remember. */
function stillNearby(smart, wireless) {
  if (!around.list.length) return smart.filter((d) => d.added === false).map(({ id, name, kind, needs }) => ({ id, name, kind, needs }));
  // Its order is kept as it was read out. What is connected by now is only left out when asked for by name.
  return around.list.map((d) => ({ ...d, needs: d.id ? smart.find((x) => x.id === d.id)?.needs ?? null : null }))
    .filter((d) => (d.id ? smart.some((x) => x.id === d.id) : true) && !(d.address && wireless.find((x) => x.address === d.address)?.connected && around.list.length === 1));
}

/** A task given by voice: planned and started at once. Changes still ask first; reading does not. */
async function delegate(goal) {
  await makePlan(goal);
  const m = team.mission;
  if (m?.phase !== 'review') { voice.say('I could not make a plan for that. Try saying it another way.'); return; }
  m.byVoice = ai.spoken = true;
  voice.say(`${andList([...new Set(m.steps.map((s) => agentName(s.agent)))])} will do it.`);
  await runMission(m);
  if (!m.stopped) voice.say(m.steps.filter((s) => s.result).map((s) => s.result.slice(0, 400)).join(' '));
}
