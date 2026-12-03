'use strict';
// backend.js with mocked `vice` / `electron`: agent tools, the user's edits reaching the agent,
// the live checklist card, persistence.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vice-tasks-test-'));
const storage = {};
const sent = [];
const cards = new Map();
const activityLog = [];
const sessions = { 'tab-1': { id: 'tab-1', title: 'Claude · game', tool: 'claude', cwd: 'C:\\work\\food-cart', status: 'running' } };
const vice = {
  moduleId: 'tasks',
  dataDir: path.join(root, 'data'),
  ui: { send: (ch, p) => sent.push([ch, p]), open: async () => {} },
  storage: { get: (k, f) => (k in storage ? JSON.parse(JSON.stringify(storage[k])) : f), set: (k, v) => (storage[k] = JSON.parse(JSON.stringify(v))) },
  log: () => {},
  exports: { handle: () => {} },
  modules: { isAvailable: () => false, call: async () => {} },
  sessions: { get: async (id) => sessions[id] || null, focus: async () => {} },
  activity: {
    show: (c) => (cards.set(c.id, c), activityLog.push(['show', c.id])),
    update: (id, p) => (cards.set(id, { ...cards.get(id), ...p }), activityLog.push(['update', id])),
    close: (id) => (cards.delete(id), activityLog.push(['close', id])),
  },
  on: () => {},
};
const electron = { ipcMain: { handle: () => {} } };
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vice') return vice;
  if (request === 'electron') return electron;
  return origLoad.call(this, request, parent, isMain);
};
const { api, tools, TOOLS, store } = require('../backend');
const { TaskStore } = require('../lib/tasks');

const meta = { agent: 'claude', sessionId: 'tab-1', callId: 'c1' };

test('tools are declared with plain JSON schemas', () => {
  assert.deepEqual(TOOLS.map((t) => t.name), ['plan', 'update', 'add', 'read']);
  for (const t of TOOLS) {
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(!JSON.stringify(t.inputSchema).includes('"type":["'), `${t.name} has no type arrays`);
  }
});

test('plan shows a checklist card next to the agent tab and returns numbered steps', async () => {
  const out = await tools.plan({ title: 'Add the login screen', steps: ['Write the form', 'Hook up the API', 'Tests', 'Docs', 'Ship'] }, meta);
  assert.match(out, /Task list "Add the login screen" — 0\/5 done/);
  assert.match(out, /1\. \[ \] Write the form/);
  assert.match(out, /Next: step 1/);
  const list = store.current(meta);
  assert.equal(list.cwd, 'C:\\work\\food-cart', 'project folder taken from the Vice tab');
  const card = cards.get(`list-${list.id}`);
  assert.ok(card, 'card shown');
  assert.equal(card.sessionId, 'tab-1');
  assert.equal(card.checklist, true);
  assert.equal(card.subtitle, '0/5 · food-cart');
  assert.deepEqual(card.items.map((i) => i.status), ['waiting', 'waiting', 'waiting', 'waiting', 'waiting']);
});

test('update: doing / done by number, id or text; several at once; blocked with a note', async () => {
  await tools.update({ step: 1, status: 'doing' }, meta);
  let out = await tools.update({ step: '1', status: 'done' }, meta);
  assert.match(out, /1\. \[x\] Write the form/);
  out = await tools.update({ step: 'Hook up', status: 'doing' }, meta);
  assert.match(out, /2\. \[>\] Hook up the API {3}← in progress/);
  const list = store.current(meta);
  out = await tools.update({ steps: [2, list.steps[2].id], status: 'done' }, meta);
  assert.match(out, /3\/5 done/);
  out = await tools.update({ step: 4, status: 'blocked', note: 'No docs folder yet' }, meta);
  assert.match(out, /4\. \[!\] Docs {3}\(blocked\)\n {6}note: No docs folder yet/);
  const card = cards.get(`list-${list.id}`);
  assert.deepEqual(card.items.map((i) => i.status), ['done', 'done', 'done', 'error', 'waiting']);
  assert.equal(card.status, 'waiting');
  assert.equal(card.subtitle, '3/5 · food-cart');
  await assert.rejects(tools.update({ step: 9, status: 'done' }, meta), /no step 9; the list has 5/);
  await assert.rejects(tools.update({ step: 1, status: 'finished' }, meta), /status is one of/);
  await assert.rejects(tools.update({ status: 'done' }, meta), /which step/);
});

test("the user's edits in the Tasks tab reach the agent once, on its next call", async () => {
  const list = store.current(meta);
  api.setStatus(list.id, list.steps[3].id, 'skipped');
  api.addStep(list.id, 'Update the changelog');
  api.editStep(list.id, list.steps[4].id, 'Ship it to Steam');
  api.noteStep(list.id, list.steps[0].id, 'use the new colors');
  assert.equal(list.inbox.length, 4);
  let out = await tools.read({}, meta);
  assert.match(out, /Changed by the user since your last look/);
  assert.match(out, /The user skipped step 4 "Docs"/);
  assert.match(out, /The user added step 6 "Update the changelog"/);
  assert.match(out, /from "Ship" to "Ship it to Steam"/);
  assert.match(out, /6\. \[ \] Update the changelog {3}\(added by the user\)/);
  out = await tools.read({}, meta);
  assert.doesNotMatch(out, /Changed by the user/, 'handed over only once');
  // a user's change does not pop up a card that is not shown, but updates one that is
  assert.equal(cards.get(`list-${list.id}`).items.length, 6);
});

test('finishing every step marks the list done and the card finished', async () => {
  let out = await tools.update({ steps: [5, 6], status: 'done' }, meta);
  assert.match(out, /6\/6 done \(finished\)/);
  assert.match(out, /Every step is done/);
  const list = store.lists[0];
  assert.equal(list.status, 'done');
  assert.ok(list.doneAt);
  assert.equal(cards.get(`list-${list.id}`).status, 'done');
  // unchecking reopens it
  api.setStatus(list.id, list.steps[5].id, 'todo');
  assert.equal(list.status, 'active');
  api.setStatus(list.id, list.steps[5].id, 'done');
});

test('add inserts steps after / before; a new plan replaces the tab\'s list and closes the old card', async () => {
  const first = await tools.plan({ steps: ['A', 'C'] }, meta);
  assert.match(first, /Task list "A"/, 'title defaults to the first step');
  let out = await tools.add({ steps: ['B'], after: 1 }, meta);
  assert.match(out, /1\. \[ \] A\n2\. \[ \] B\n3\. \[ \] C/);
  out = await tools.add({ steps: ['Start'], before: 'A' }, meta);
  assert.match(out, /1\. \[ \] Start\n2\. \[ \] A/);
  const old = store.current(meta);
  await tools.plan({ title: 'Something else', steps: ['X'] }, meta);
  assert.equal(old.status, 'closed');
  assert.equal(cards.get(`list-${old.id}`).status, 'stopped');
  assert.equal(store.current(meta).title, 'Something else');
  // another tab has its own list
  await assert.rejects(tools.update({ step: 1, status: 'done' }, { agent: 'codex', sessionId: 'tab-2' }), /no task list in this tab yet/);
  const r = await tools.read({ recent: true }, meta);
  assert.equal(r.split('\n').length, 3);
});

test('agents outside a Vice tab get lists per agent and folder', async () => {
  const m = { agent: 'codex', cwd: 'D:\\proj' };
  await tools.plan({ steps: ['one'] }, m);
  assert.match(await tools.read({}, m), /1\. \[ \] one/);
  assert.match(await tools.read({}, { agent: 'codex', cwd: 'D:\\other' }), /no task list/);
});

test('user list actions: move, remove, rename, close / reopen, delete, clear finished', () => {
  const list = store.plan({ agent: 'claude', sessionId: 'tab-9' }, { title: 'T', steps: ['1', '2', '3'] });
  api.moveStep(list.id, list.steps[0].id, 2);
  assert.deepEqual(list.steps.map((s) => s.text), ['2', '3', '1']);
  api.removeStep(list.id, list.steps[1].id);
  assert.deepEqual(list.steps.map((s) => s.text), ['2', '1']);
  api.rename(list.id, 'Renamed');
  assert.equal(list.title, 'Renamed');
  api.close(list.id);
  assert.equal(list.status, 'closed');
  api.reopen(list.id);
  assert.equal(list.status, 'active');
  const before = store.lists.length;
  const cleared = api.clearFinished();
  assert.ok(cleared >= 2);
  assert.ok(store.lists.every((l) => l.status === 'active'));
  assert.equal(store.lists.length, before - cleared);
  assert.equal(api.remove(list.id), true);
  assert.ok(!store.lists.some((l) => l.id === list.id));
});

test('lists persist across restarts', () => {
  const file = path.join(vice.dataDir, 'tasks.json');
  assert.ok(fs.existsSync(file));
  const again = new TaskStore({ file });
  assert.deepEqual(again.lists.map((l) => l.id), store.lists.map((l) => l.id));
});

test('the live checklist can be turned off', async () => {
  await api.setCards(false);
  const n = cards.size;
  await tools.plan({ steps: ['quiet'] }, { agent: 'claude', sessionId: 'tab-3' });
  assert.equal(cards.size, n, 'no new card');
  await api.setCards(true);
});
