'use strict';
// Tasks for Vice: the step list an AI agent works through for the job you gave it. The agent
// writes it with tools (tasks_plan / tasks_update / tasks_add / tasks_read, served by Agent
// Tools); you watch it as a live checklist next to the agent's tab and in the Tasks tab, where
// you can check, edit, add, reorder or remove steps — the agent is told on its next call.

const vice = require('vice');
const { ipcMain } = require('electron');
const path = require('path');
const { TaskStore, render, progress } = require('./lib/tasks');

const DONE_CARD_MS = 45_000; // a finished list's card stays this long
const CLOSED_CARD_MS = 8_000;

const send = (ch, payload) => {
  try {
    vice.ui.send(ch, payload);
  } catch {
    /* no tab open */
  }
};

function settings() {
  const s = vice.storage.get('settings', {}) || {};
  return { cards: s.cards !== false, last: s.last || null };
}
function saveSettings(patch) {
  const next = { ...settings(), ...patch };
  vice.storage.set('settings', next);
  return next;
}

const avail = (id) => {
  try {
    return !!(vice.modules && vice.modules.isAvailable(id));
  } catch {
    return false;
  }
};
const activityOn = () => !!(vice.activity && typeof vice.activity.show === 'function') && settings().cards;

// ------------------------------------------------------------------ the live checklist card

const cards = new Map(); // listId -> { shown: bool, timer }
const dismissed = new Set(); // list ids whose card the user closed

const ITEM_STATUS = { todo: 'waiting', doing: 'running', done: 'done', skipped: 'stopped', blocked: 'error' };
const project = (list) => (list.cwd ? path.basename(list.cwd) : '');

function cardView(list) {
  const { done, total } = progress(list);
  const status = list.status === 'done' ? 'done' : list.status === 'closed' ? 'stopped' : list.steps.some((s) => s.status === 'blocked') ? 'waiting' : 'running';
  return {
    title: list.title.length > 80 ? list.title.slice(0, 79) + '…' : list.title,
    subtitle: [`${done}/${total}`, project(list)].filter(Boolean).join(' · '),
    iconModuleId: vice.moduleId,
    status,
    checklist: true,
    // check / reword / add steps right on the card (Vice with editable checklists; others ignore it)
    editable: list.status !== 'closed',
    items: list.steps.map((s) => ({ id: s.id, label: s.text.length > 200 ? s.text.slice(0, 199) + '…' : s.text, detail: s.note ? s.note.slice(0, 90) : undefined, status: ITEM_STATUS[s.status] || 'waiting' })),
    actions: [{ id: 'open', label: 'Open in Tasks', kind: 'default' }],
    autoCollapseMs: 6000,
  };
}

function closeCard(listId) {
  const c = cards.get(listId);
  if (!c) return;
  clearTimeout(c.timer);
  cards.delete(listId);
  try {
    vice.activity.close(`list-${listId}`);
  } catch {
    /* already gone */
  }
}

/** Show / refresh the card of a list. `byAgent`: only agent changes bring up a card that is not shown. */
function syncCard(list, byAgent) {
  if (!vice.activity || typeof vice.activity.show !== 'function') return;
  if (list.status === 'deleted') return closeCard(list.id);
  const c = cards.get(list.id);
  if (!c && (!byAgent || !activityOn() || dismissed.has(list.id) || list.status === 'closed')) return;
  const view = cardView(list);
  try {
    if (c) vice.activity.update(`list-${list.id}`, view);
    else {
      vice.activity.show({ id: `list-${list.id}`, ...(list.sessionId ? { sessionId: list.sessionId } : {}), ...view });
      cards.set(list.id, { timer: null });
    }
  } catch (err) {
    vice.log('activity failed:', err && err.message);
    return;
  }
  const rec = cards.get(list.id);
  clearTimeout(rec.timer);
  rec.timer = null;
  if (list.status === 'done' || list.status === 'closed') {
    rec.timer = setTimeout(() => closeCard(list.id), list.status === 'done' ? DONE_CARD_MS : CLOSED_CARD_MS);
    if (rec.timer.unref) rec.timer.unref();
  }
}

// ------------------------------------------------------------------ store

const store = new TaskStore({
  file: path.join(vice.dataDir, 'tasks.json'),
  onChange: (list, why) => {
    if (list) syncCard(list, why === 'plan' || why === 'update' || why === 'add');
    send('changed', { id: list && list.id, why });
  },
});

// fill in the project folder from the Vice tab when the agent did not send one
async function withCwd(meta = {}) {
  if (meta.cwd || !meta.sessionId || !vice.sessions || typeof vice.sessions.get !== 'function') return meta;
  try {
    const s = await vice.sessions.get(meta.sessionId);
    return s && s.cwd ? { ...meta, cwd: s.cwd } : meta;
  } catch {
    return meta;
  }
}

// ------------------------------------------------------------------ agent tools

// quiet: Agent Tools shows no call card for these: the checklist card is the progress view
const TOOLS = [
  {
    name: 'plan',
    description:
      'Show the user your plan as a live checklist in Vice, next to your tab: the steps of the job you were given, in order. Use it for any job with 3 or more steps (use it instead of a private todo list, so the user can follow along). Then, as you work, mark each step "doing" when you start it and "done" when it is finished with tasks_update — finished steps are struck through. A new plan replaces your previous list in this tab. The reply shows the list with step numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name of the job, e.g. "Add the login screen".' },
        steps: { type: 'array', items: { type: 'string' }, description: 'The steps, in order; short imperative sentences ("Write the form", "Hook up the API").' },
        notes: { type: 'string', description: 'Optional context for the user.' },
      },
      required: ['steps'],
    },
  },
  {
    name: 'update',
    description:
      'Mark progress on your task list: status "doing" when you start a step, "done" when it is finished (it gets struck through), "skipped" if it is not needed, "blocked" (with a note saying why) if you cannot go on. Steps by number (1 = first), id or text. You can also reword a step (text) or attach a short note. The reply shows the list and any changes the user made in the meantime — follow those.',
    inputSchema: {
      type: 'object',
      properties: {
        step: { type: 'string', description: 'The step: number (1 = first), id or its text.' },
        steps: { type: 'array', items: { type: 'string' }, description: 'Several steps at once (same change for all).' },
        status: { type: 'string', enum: ['todo', 'doing', 'done', 'skipped', 'blocked'] },
        note: { type: 'string', description: 'A short note on the step (why it is blocked, what was found). Empty string removes it.' },
        text: { type: 'string', description: 'New wording for one step.' },
        list: { type: 'string', description: 'Rarely needed: a list id (default: your current list in this tab).' },
      },
    },
  },
  {
    name: 'add',
    description: 'Add steps to your current task list when the job turns out to need more (default: at the end; or after / before a step).',
    inputSchema: {
      type: 'object',
      properties: {
        steps: { type: 'array', items: { type: 'string' } },
        after: { type: 'string', description: 'Insert after this step (number, id or text).' },
        before: { type: 'string', description: 'Insert before this step.' },
        list: { type: 'string' },
      },
      required: ['steps'],
    },
  },
  {
    name: 'read',
    description: 'Read your current task list in this tab, including steps the user checked, edited, added or removed in the Tasks tab (they are listed under "Changed by the user"). recent: true lists your recent lists too.',
    inputSchema: { type: 'object', properties: { recent: { type: 'boolean' }, list: { type: 'string' } } },
  },
];

const tools = {
  async plan(args, meta) {
    const list = store.plan(await withCwd(meta), args);
    return `${render(list)}\n\n(The user sees this as a checklist next to your tab. Mark step 1 "doing" with tasks_update when you start it.)`;
  },
  async update(args, meta) {
    const list = store.update(await withCwd(meta), args);
    return render(list, { inbox: store.takeInbox(list) });
  },
  async add(args, meta) {
    const list = store.add(await withCwd(meta), args);
    return render(list, { inbox: store.takeInbox(list) });
  },
  async read(args, meta) {
    const m = await withCwd(meta);
    if (args.recent) {
      const mine = store.lists.filter((l) => (meta.sessionId ? l.sessionId === meta.sessionId : l.cwd === m.cwd)).slice(0, 10);
      if (!mine.length) return 'No task lists in this tab yet.';
      return mine.map((l) => `${l.id} · ${l.title} · ${progress(l).done}/${progress(l).total} · ${l.status}`).join('\n');
    }
    let list;
    try {
      list = store.listFor(m, args.list);
    } catch (err) {
      return err.message;
    }
    return render(list, { inbox: store.takeInbox(list) });
  },
};

for (const t of TOOLS) t.quiet = true;
for (const t of TOOLS) {
  vice.exports.handle(`tool:${t.name}`, async (_ctx, args = {}, meta = {}) => tools[t.name](args || {}, meta || {}));
}

async function registerTools() {
  try {
    if (!avail('agent-tools')) return;
    await vice.modules.call('agent-tools', 'registerTools', [TOOLS]);
  } catch (err) {
    vice.log('agent-tools registration skipped:', err && (err.code || err.message));
  }
}

/** A step checked / reworded / added on the checklist card: the same as doing it in the Tasks tab. */
function cardEdit(listId, item) {
  try {
    const list = store.get(listId);
    if (!list || list.status === 'closed' || list.status === 'deleted') return;
    if (item.op === 'toggle') {
      const step = list.steps.find((s) => s.id === item.id);
      if (step) store.userStatus(listId, step.id, step.status === 'done' ? 'todo' : 'done');
    } else if (item.op === 'edit') {
      if (list.steps.some((s) => s.id === item.id)) store.userEdit(listId, item.id, String(item.text || ''));
    } else if (item.op === 'add') {
      store.userAdd(listId, String(item.text || ''), item.id || null);
    }
  } catch (err) {
    vice.log('card edit failed:', err && err.message);
  }
}

if (typeof vice.on === 'function') {
  vice.on('activity-action', ({ cardId, actionId, item }) => {
    const listId = String(cardId || '').replace(/^list-/, '');
    if (item && typeof item === 'object') return cardEdit(listId, item);
    if (actionId === 'open') {
      saveSettings({ last: listId });
      send('focus', { id: listId });
      Promise.resolve(vice.ui.open()).catch(() => {});
    } else if (actionId === 'vice:dismiss') {
      const c = cards.get(listId);
      if (c) clearTimeout(c.timer);
      cards.delete(listId);
      dismissed.add(listId);
    }
  });
  vice.on('modules-change', () => {
    registerTools();
    send('features', features());
  });
}

const features = () => ({ agentTools: avail('agent-tools'), cards: settings().cards });

// ------------------------------------------------------------------ the UI api

const api = {
  async state() {
    // tab titles for lists whose tab is still open
    const tabs = {};
    if (vice.sessions && typeof vice.sessions.get === 'function') {
      const ids = [...new Set(store.lists.filter((l) => l.sessionId && l.status === 'active').map((l) => l.sessionId))].slice(0, 40);
      await Promise.all(
        ids.map(async (id) => {
          try {
            const s = await vice.sessions.get(id);
            if (s) tabs[id] = { title: s.title, tool: s.tool };
          } catch {
            /* closed */
          }
        })
      );
    }
    return { lists: store.lists, tabs, features: features(), last: settings().last };
  },
  setStatus: (listId, stepId, status) => (store.userStatus(listId, stepId, status), true),
  editStep: (listId, stepId, text) => (store.userEdit(listId, stepId, text), true),
  noteStep: (listId, stepId, note) => (store.userNote(listId, stepId, note), true),
  addStep: (listId, text, afterId) => (store.userAdd(listId, text, afterId || null), true),
  removeStep: (listId, stepId) => (store.userRemove(listId, stepId), true),
  moveStep: (listId, stepId, to) => (store.userMove(listId, stepId, to), true),
  rename: (listId, title) => (store.userRename(listId, title), true),
  close: (listId) => (store.userClose(listId), true),
  reopen: (listId) => (store.userReopen(listId), true),
  remove: (listId) => store.userDelete(listId),
  clearFinished: () => store.clearFinished(),
  select: (listId) => (saveSettings({ last: listId || null }), true),
  setCards: (on) => {
    saveSettings({ cards: !!on });
    if (!on) for (const id of [...cards.keys()]) closeCard(id);
    send('features', features());
    return true;
  },
  async focusTab(sessionId) {
    if (!vice.sessions || typeof vice.sessions.focus !== 'function') throw new Error('This Vice version cannot switch tabs from a module.');
    await vice.sessions.focus(String(sessionId));
    return true;
  },
};

ipcMain.handle('api', async (_event, method, ...args) => {
  const fn = api[method];
  if (typeof fn !== 'function') throw new Error(`Unknown method ${method}`);
  return fn(...args);
});

registerTools();

module.exports = { api, tools, TOOLS, store }; // for tests
