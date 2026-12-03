'use strict';
// Task lists: an agent's step-by-step plan for the job it was given, kept per Vice tab (session).
// Agents write them with tools (plan / update / add / read); the user can check, edit, add or
// remove steps in the Tasks tab, and those changes are handed to the agent on its next call.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUSES = ['todo', 'doing', 'done', 'skipped', 'blocked'];
const FINISHED = new Set(['done', 'skipped']);
const MAX_LISTS = 300;
const MAX_STEPS = 60;
const MAX_TEXT = 300;
const MAX_NOTE = 500;
const MAX_TITLE = 120;

const newId = () => crypto.randomBytes(5).toString('hex');
const clean = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

/** Who a list belongs to: the Vice tab (session) when known, else the agent in that folder. */
function ownerOf(meta = {}) {
  if (meta.sessionId) return `s:${meta.sessionId}`;
  return `a:${meta.agent || 'agent'}:${(meta.cwd || '').toLowerCase()}`;
}

function progress(list) {
  const total = list.steps.length;
  const done = list.steps.filter((s) => FINISHED.has(s.status)).length;
  return { done, total };
}

class TaskStore {
  /** opts: { file, onChange(list|null, why) } */
  constructor({ file, onChange = () => {} } = {}) {
    this.file = file;
    this.onChange = onChange;
    this.lists = [];
    this.load();
  }

  load() {
    if (!this.file) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.lists = Array.isArray(data.lists) ? data.lists.filter((l) => l && l.id && Array.isArray(l.steps)) : [];
    } catch {
      this.lists = [];
    }
  }

  save() {
    if (!this.file) return;
    // keep every unfinished list; drop the oldest finished ones past the cap
    if (this.lists.length > MAX_LISTS) {
      const keep = new Set(this.lists.filter((l) => l.status === 'active').map((l) => l.id));
      const byAge = [...this.lists].sort((a, b) => b.updatedAt - a.updatedAt);
      for (const l of byAge) if (keep.size < MAX_LISTS) keep.add(l.id);
      this.lists = this.lists.filter((l) => keep.has(l.id));
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, lists: this.lists }, null, 1));
    fs.renameSync(tmp, this.file);
  }

  changed(list, why) {
    if (list) {
      list.updatedAt = Date.now();
      const { done, total } = progress(list);
      const wasDone = list.status === 'done';
      if (list.status !== 'closed') list.status = total > 0 && done === total ? 'done' : 'active';
      if (list.status === 'done' && !wasDone) list.doneAt = Date.now();
      if (list.status !== 'done') delete list.doneAt;
    }
    this.save();
    try {
      this.onChange(list, why);
    } catch {
      /* listener errors don't break the store */
    }
  }

  get(id) {
    const l = this.lists.find((x) => x.id === id);
    if (!l) throw new Error('No such task list');
    return l;
  }

  /** The newest list of this tab / agent that is not closed. */
  current(meta) {
    const owner = ownerOf(meta);
    return this.lists.find((l) => l.owner === owner && l.status !== 'closed') || null;
  }

  // ------------------------------------------------------------------ agent side

  plan(meta = {}, { title, steps, notes } = {}) {
    const items = (Array.isArray(steps) ? steps : []).map((s) => clean(typeof s === 'object' && s ? s.text : s, MAX_TEXT)).filter(Boolean);
    if (!items.length) throw new Error('steps: give the steps of the job, in order (at least one).');
    if (items.length > MAX_STEPS) throw new Error(`At most ${MAX_STEPS} steps.`);
    const owner = ownerOf(meta);
    // a new plan closes this tab's previous list (finished lists stay "done")
    for (const l of this.lists) {
      if (l.owner === owner && l.status === 'active') {
        l.status = 'closed';
        l.updatedAt = Date.now();
        this.onChange(l, 'closed');
      }
    }
    const now = Date.now();
    const list = {
      id: newId(),
      title: clean(title, MAX_TITLE) || items[0],
      owner,
      agent: meta.agent || 'agent',
      sessionId: meta.sessionId || null,
      cwd: meta.cwd || null,
      notes: clean(notes, MAX_NOTE) || undefined,
      status: 'active',
      createdAt: now,
      updatedAt: now,
      steps: items.map((text) => ({ id: newId(), text, status: 'todo', by: 'agent' })),
      inbox: [],
    };
    this.lists.unshift(list);
    this.changed(list, 'plan');
    return list;
  }

  /** The list an agent call works on: `list` (id) or the tab's current one. */
  listFor(meta, listId) {
    if (listId) {
      const l = this.get(String(listId));
      return l;
    }
    const l = this.current(meta);
    if (!l) throw new Error('There is no task list in this tab yet. Start one with tasks_plan (the steps of the job, in order).');
    return l;
  }

  /** Step by 1-based number, id, or exact / leading text. */
  stepOf(list, ref) {
    if (ref == null || ref === '') throw new Error('step: a step number (1 = first), id or its text.');
    const n = Number(ref);
    if (Number.isInteger(n) && String(ref).trim() === String(n)) {
      const s = list.steps[n - 1];
      if (!s) throw new Error(`There is no step ${n}; the list has ${list.steps.length}.`);
      return s;
    }
    const r = String(ref).trim();
    const s = list.steps.find((x) => x.id === r) || list.steps.find((x) => x.text.toLowerCase() === r.toLowerCase()) || list.steps.find((x) => x.text.toLowerCase().startsWith(r.toLowerCase()));
    if (!s) throw new Error(`No step matches "${r}".`);
    return s;
  }

  setStatus(step, status, by) {
    if (!STATUSES.includes(status)) throw new Error(`status is one of: ${STATUSES.join(', ')}`);
    const now = Date.now();
    if (status === 'doing' && step.status !== 'doing') step.startedAt = now;
    if (FINISHED.has(status) && !FINISHED.has(step.status)) step.doneAt = now;
    if (!FINISHED.has(status)) delete step.doneAt;
    step.status = status;
    step.by = by;
  }

  update(meta = {}, args = {}) {
    const list = this.listFor(meta, args.list);
    const refs = Array.isArray(args.steps) ? args.steps : args.step != null ? [args.step] : [];
    if (!refs.length) throw new Error('step (or steps): which step(s) to change — a number (1 = first), id or text.');
    const steps = refs.map((r) => this.stepOf(list, r));
    if (args.status == null && args.text == null && args.note == null) throw new Error('Nothing to change: give status, text or note.');
    for (const s of steps) {
      if (args.status != null) this.setStatus(s, String(args.status), 'agent');
      if (args.text != null && steps.length === 1) s.text = clean(args.text, MAX_TEXT) || s.text;
      if (args.note != null) {
        const note = clean(args.note, MAX_NOTE);
        if (note) s.note = note;
        else delete s.note;
      }
    }
    // starting a step: an earlier step still "doing" is assumed finished only if the agent says so,
    // so nothing else changes here
    this.changed(list, 'update');
    return list;
  }

  add(meta = {}, args = {}) {
    const list = this.listFor(meta, args.list);
    const items = (Array.isArray(args.steps) ? args.steps : args.step != null ? [args.step] : []).map((s) => clean(s, MAX_TEXT)).filter(Boolean);
    if (!items.length) throw new Error('steps: the step(s) to add.');
    if (list.steps.length + items.length > MAX_STEPS) throw new Error(`A list holds at most ${MAX_STEPS} steps.`);
    let at = list.steps.length;
    if (args.after != null) at = list.steps.indexOf(this.stepOf(list, args.after)) + 1;
    else if (args.before != null) at = list.steps.indexOf(this.stepOf(list, args.before));
    list.steps.splice(at, 0, ...items.map((text) => ({ id: newId(), text, status: 'todo', by: 'agent' })));
    this.changed(list, 'add');
    return list;
  }

  /** The user's changes the agent has not seen yet (cleared once handed over). */
  takeInbox(list) {
    const out = list.inbox || [];
    list.inbox = [];
    if (out.length) this.save();
    return out;
  }

  // ------------------------------------------------------------------ user side (Tasks tab)

  tell(list, text) {
    list.inbox = [...(list.inbox || []), { at: Date.now(), text }].slice(-30);
  }

  userStatus(listId, stepId, status) {
    const list = this.get(listId);
    const step = this.stepOf(list, stepId);
    if (step.status === status) return list;
    this.setStatus(step, status, 'user');
    const n = list.steps.indexOf(step) + 1;
    const verb = { done: 'checked off', todo: 'unchecked', doing: 'marked as in progress', skipped: 'skipped', blocked: 'marked as blocked' }[status];
    this.tell(list, `The user ${verb} step ${n} "${step.text}".`);
    this.changed(list, 'user');
    return list;
  }

  userEdit(listId, stepId, text) {
    const list = this.get(listId);
    const step = this.stepOf(list, stepId);
    const t = clean(text, MAX_TEXT);
    if (!t || t === step.text) return list;
    this.tell(list, `The user changed step ${list.steps.indexOf(step) + 1} from "${step.text}" to "${t}".`);
    step.text = t;
    this.changed(list, 'user');
    return list;
  }

  userNote(listId, stepId, note) {
    const list = this.get(listId);
    const step = this.stepOf(list, stepId);
    const t = clean(note, MAX_NOTE);
    if ((step.note || '') === t) return list;
    if (t) {
      step.note = t;
      this.tell(list, `The user noted on step ${list.steps.indexOf(step) + 1} "${step.text}": ${t}`);
    } else delete step.note;
    this.changed(list, 'user');
    return list;
  }

  userAdd(listId, text, afterId = null) {
    const list = this.get(listId);
    const t = clean(text, MAX_TEXT);
    if (!t) return list;
    if (list.steps.length >= MAX_STEPS) throw new Error(`A list holds at most ${MAX_STEPS} steps.`);
    let at = list.steps.length;
    if (afterId) at = list.steps.indexOf(this.stepOf(list, afterId)) + 1;
    list.steps.splice(at, 0, { id: newId(), text: t, status: 'todo', by: 'user', added: 'user' });
    this.tell(list, `The user added step ${at + 1} "${t}".`);
    this.changed(list, 'user');
    return list;
  }

  userRemove(listId, stepId) {
    const list = this.get(listId);
    const step = this.stepOf(list, stepId);
    const n = list.steps.indexOf(step);
    list.steps.splice(n, 1);
    this.tell(list, `The user removed step ${n + 1} "${step.text}" (the steps after it moved up).`);
    this.changed(list, 'user');
    return list;
  }

  userMove(listId, stepId, toIndex) {
    const list = this.get(listId);
    const step = this.stepOf(list, stepId);
    const from = list.steps.indexOf(step);
    const to = Math.max(0, Math.min(list.steps.length - 1, Number(toIndex) | 0));
    if (from === to) return list;
    list.steps.splice(from, 1);
    list.steps.splice(to, 0, step);
    this.tell(list, `The user moved "${step.text}" to step ${to + 1}.`);
    this.changed(list, 'user');
    return list;
  }

  userRename(listId, title) {
    const list = this.get(listId);
    const t = clean(title, MAX_TITLE);
    if (!t || t === list.title) return list;
    list.title = t;
    this.changed(list, 'user');
    return list;
  }

  userClose(listId) {
    const list = this.get(listId);
    list.status = 'closed';
    this.changed(list, 'user');
    return list;
  }

  userReopen(listId) {
    const list = this.get(listId);
    list.status = 'active';
    this.changed(list, 'user');
    return list;
  }

  userDelete(listId) {
    const i = this.lists.findIndex((l) => l.id === listId);
    if (i < 0) return false;
    const [l] = this.lists.splice(i, 1);
    l.status = 'deleted';
    this.save();
    this.onChange(l, 'deleted');
    return true;
  }

  clearFinished() {
    const gone = this.lists.filter((l) => l.status !== 'active');
    this.lists = this.lists.filter((l) => l.status === 'active');
    this.save();
    for (const l of gone) this.onChange({ ...l, status: 'deleted' }, 'deleted');
    return gone.length;
  }
}

// ------------------------------------------------------------------ text for the agent

const BOX = { todo: '[ ]', doing: '[>]', done: '[x]', skipped: '[-]', blocked: '[!]' };

function render(list, { inbox = [] } = {}) {
  const { done, total } = progress(list);
  const lines = [`Task list "${list.title}" — ${done}/${total} done${list.status === 'done' ? ' (finished)' : list.status === 'closed' ? ' (closed)' : ''}`];
  list.steps.forEach((s, i) => {
    let line = `${i + 1}. ${BOX[s.status] || '[ ]'} ${s.text}`;
    if (s.status === 'doing') line += '   ← in progress';
    if (s.status === 'blocked') line += '   (blocked)';
    if (s.added === 'user' && s.status === 'todo') line += '   (added by the user)';
    if (s.note) line += `\n      note: ${s.note}`;
    lines.push(line);
  });
  if (inbox.length) {
    lines.push('', 'Changed by the user since your last look (follow these):');
    for (const m of inbox) lines.push(`- ${m.text}`);
  }
  const next = list.steps.findIndex((s) => s.status === 'doing') >= 0 ? null : list.steps.findIndex((s) => s.status === 'todo');
  if (list.status === 'active' && next != null && next >= 0) lines.push('', `Next: step ${next + 1}. Mark it "doing" when you start and "done" when it is finished.`);
  if (list.status === 'done') lines.push('', 'Every step is done.');
  return lines.join('\n');
}

module.exports = { TaskStore, render, progress, ownerOf, STATUSES };
