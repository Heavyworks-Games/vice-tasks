import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { api, on, setToast, ago } from './api.js';

const FINISHED = new Set(['done', 'skipped']);
const prog = (l) => ({ done: l.steps.filter((s) => FINISHED.has(s.status)).length, total: l.steps.length });
const base = (p) => (p ? p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '');
const AGENT = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', agy: 'Antigravity', cursor: 'Cursor' };
const agentName = (a) => AGENT[String(a || '').toLowerCase()] || (a ? a[0].toUpperCase() + a.slice(1) : 'Agent');
const STATUS_LABEL = { doing: 'In progress', blocked: 'Blocked', skipped: 'Skipped' };

function Bar({ done, total, size = 'sm' }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <span className={`bar ${size}`}>
      <span className={`bar-fill ${done === total && total ? 'full' : ''}`} style={{ width: `${pct}%` }} />
    </span>
  );
}

function Check({ status, onClick, title }) {
  return (
    <button className={`check is-${status}`} onClick={onClick} title={title} aria-label={title}>
      {status === 'done' && (
        <svg viewBox="0 0 16 16" width="12" height="12">
          <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
      {status === 'skipped' && <span className="dash" />}
      {status === 'blocked' && <span className="bang">!</span>}
      {status === 'doing' && <span className="spin" />}
    </button>
  );
}

function Menu({ menu, close }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && close();
    const d = () => close();
    window.addEventListener('keydown', k);
    window.addEventListener('mousedown', d);
    return () => (window.removeEventListener('keydown', k), window.removeEventListener('mousedown', d));
  }, [close]);
  if (!menu) return null;
  const x = Math.min(menu.x, window.innerWidth - 220);
  const y = Math.min(menu.y, window.innerHeight - menu.items.length * 30 - 16);
  return (
    <div className="menu" style={{ left: x, top: y }} onMouseDown={(e) => e.stopPropagation()}>
      {menu.items.map((it, i) =>
        it === '-' ? (
          <div key={i} className="menu-sep" />
        ) : (
          <button
            key={i}
            className={`menu-item ${it.danger ? 'danger' : ''}`}
            disabled={it.disabled}
            onClick={() => {
              close();
              it.run();
            }}
          >
            <span>{it.label}</span>
            {it.hint && <span className="menu-hint">{it.hint}</span>}
          </button>
        )
      )}
    </div>
  );
}

/** A text that turns into an input on double-click (Enter saves, Esc cancels). */
function Editable({ value, onSave, className = '', placeholder = '', editing, setEditing, multiline = false }) {
  const [draft, setDraft] = useState(value);
  const ref = useRef(null);
  useEffect(() => {
    if (editing) {
      setDraft(value);
      requestAnimationFrame(() => ref.current && (ref.current.focus(), ref.current.select()));
    }
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!editing)
    return (
      <span className={className} onDoubleClick={() => setEditing(true)}>
        {value || <span className="muted">{placeholder}</span>}
      </span>
    );
  const done = (save) => {
    setEditing(false);
    if (save && draft.trim() !== value) onSave(draft.trim());
  };
  const Tag = multiline ? 'textarea' : 'input';
  return (
    <Tag
      ref={ref}
      className={`edit ${className}`}
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), done(true));
        if (e.key === 'Escape') (e.preventDefault(), done(false));
      }}
      rows={multiline ? 2 : undefined}
    />
  );
}

function StepRow({ list, step, index, setMenu, drag, setDrag }) {
  const [editing, setEditing] = useState(false);
  const [noting, setNoting] = useState(false);
  const toggle = () => api('setStatus', list.id, step.id, FINISHED.has(step.status) ? 'todo' : 'done');
  const menu = (x, y) =>
    setMenu({
      x,
      y,
      items: [
        { label: 'In progress', disabled: step.status === 'doing', run: () => api('setStatus', list.id, step.id, 'doing') },
        { label: step.status === 'done' ? 'Mark as not done' : 'Done', run: toggle },
        { label: 'Skip', disabled: step.status === 'skipped', run: () => api('setStatus', list.id, step.id, 'skipped') },
        { label: 'Blocked', disabled: step.status === 'blocked', run: () => api('setStatus', list.id, step.id, 'blocked') },
        '-',
        { label: 'Edit', hint: 'double-click', run: () => setEditing(true) },
        { label: step.note ? 'Edit note' : 'Add a note for the agent', run: () => setNoting(true) },
        { label: 'Move up', disabled: index === 0, run: () => api('moveStep', list.id, step.id, index - 1) },
        { label: 'Move down', disabled: index === list.steps.length - 1, run: () => api('moveStep', list.id, step.id, index + 1) },
        '-',
        { label: 'Delete step', danger: true, run: () => api('removeStep', list.id, step.id) },
      ],
    });
  return (
    <li
      className={`step is-${step.status} ${drag && drag.over === index ? `drop-${drag.from < index ? 'after' : 'before'}` : ''} ${drag && drag.from === index ? 'dragging' : ''}`}
      draggable={!editing && !noting}
      onDragStart={(e) => (e.dataTransfer.setData('text/plain', step.id), (e.dataTransfer.effectAllowed = 'move'), setDrag({ from: index, over: index }))}
      onDragOver={(e) => (e.preventDefault(), drag && drag.over !== index && setDrag({ ...drag, over: index }))}
      onDrop={(e) => {
        e.preventDefault();
        if (drag && drag.from !== index) api('moveStep', list.id, list.steps[drag.from].id, index);
        setDrag(null);
      }}
      onDragEnd={() => setDrag(null)}
      onContextMenu={(e) => (e.preventDefault(), menu(e.clientX, e.clientY))}
    >
      <span className="grip" title="Drag to reorder">
        ⋮⋮
      </span>
      <Check status={step.status} onClick={toggle} title={FINISHED.has(step.status) ? 'Mark as not done' : 'Mark as done'} />
      <span className="num">{index + 1}</span>
      <div className="step-body">
        <div className="step-line">
          <Editable className="step-text" value={step.text} editing={editing} setEditing={setEditing} onSave={(t) => api('editStep', list.id, step.id, t)} />
          {STATUS_LABEL[step.status] && <span className={`pill is-${step.status}`}>{STATUS_LABEL[step.status]}</span>}
          {step.added === 'user' && <span className="pill you" title="You added this step">you</span>}
        </div>
        {(step.note || noting) && (
          <Editable className="step-note" value={step.note || ''} placeholder="A note for the agent" multiline editing={noting} setEditing={setNoting} onSave={(t) => api('noteStep', list.id, step.id, t)} />
        )}
      </div>
      <span className="step-time">{step.doneAt && FINISHED.has(step.status) ? ago(step.doneAt) : ''}</span>
      <button className="more" title="More" onClick={(e) => (e.stopPropagation(), menu(e.clientX, e.clientY))}>
        ⋯
      </button>
    </li>
  );
}

function ListView({ list, tab, setMenu }) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const [drag, setDrag] = useState(null);
  const { done, total } = prog(list);
  const add = () => {
    if (!draft.trim()) return;
    api('addStep', list.id, draft.trim());
    setDraft('');
  };
  return (
    <div className="list-view">
      <header className="lv-head">
        <div className="lv-title-row">
          <Editable className="lv-title" value={list.title} editing={renaming} setEditing={setRenaming} onSave={(t) => api('rename', list.id, t)} />
          <span className="grow" />
          {list.status === 'active' ? (
            <button className="btn" onClick={() => api('close', list.id)} title="Stop tracking this list (the agent's next plan starts a new one anyway)">
              Close list
            </button>
          ) : list.status === 'closed' ? (
            <button className="btn" onClick={() => api('reopen', list.id)}>
              Reopen
            </button>
          ) : null}
          <button
            className="btn icon"
            title="More"
            onClick={(e) =>
              setMenu({
                x: e.clientX - 180,
                y: e.clientY + 12,
                items: [
                  { label: 'Rename', run: () => setRenaming(true) },
                  { label: 'Copy as Markdown', run: () => navigator.clipboard.writeText(`## ${list.title}\n\n${list.steps.map((s) => `- [${FINISHED.has(s.status) ? 'x' : ' '}] ${s.text}${s.note ? ` — ${s.note}` : ''}`).join('\n')}\n`) },
                  '-',
                  { label: 'Delete list', danger: true, run: () => api('remove', list.id) },
                ],
              })
            }
          >
            ⋯
          </button>
        </div>
        <div className="lv-meta">
          <span className={`agent a-${String(list.agent || '').toLowerCase()}`}>{agentName(list.agent)}</span>
          {list.cwd && <span title={list.cwd}>{base(list.cwd)}</span>}
          {tab ? (
            <button className="link" onClick={() => api('focusTab', list.sessionId).catch(() => {})} title="Switch to the agent's tab">
              {tab.title || 'Show tab'} ↗
            </button>
          ) : list.sessionId && list.status === 'active' ? (
            <span className="muted">tab closed</span>
          ) : null}
          <span className="muted">started {ago(list.createdAt)}</span>
        </div>
        <div className="lv-progress">
          <Bar done={done} total={total} size="lg" />
          <span className="lv-count">
            {list.status === 'done' ? 'All done' : `${done} of ${total} done`}
            {list.status === 'closed' ? ' · closed' : ''}
          </span>
        </div>
        {list.notes && <p className="lv-notes">{list.notes}</p>}
      </header>
      <ol className="steps">
        {list.steps.map((s, i) => (
          <StepRow key={s.id} list={list} step={s} index={i} setMenu={setMenu} drag={drag} setDrag={setDrag} />
        ))}
      </ol>
      <div className="add-row">
        <span className="add-plus">+</span>
        <input placeholder="Add a step (the agent sees it on its next update)" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      </div>
      {list.inbox && list.inbox.length > 0 && <div className="pending">The agent sees your {list.inbox.length === 1 ? 'change' : `${list.inbox.length} changes`} when it next updates the list.</div>}
    </div>
  );
}

function Empty({ features }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <svg viewBox="0 0 64 64" width="56" height="56">
          <rect x="2" y="2" width="60" height="60" rx="15" fill="var(--accent-soft)" />
          <g fill="none" stroke="var(--accent)" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 21l4 4 7-8" />
            <path d="M31 21h19" />
            <circle cx="19.5" cy="42" r="4.2" strokeWidth="3.6" />
            <path d="M31 42h19" />
          </g>
        </svg>
      </div>
      <h2>No task lists yet</h2>
      <p>
        Give an AI agent a job with several steps. It writes its plan here as a checklist (<code>tasks_plan</code>), checks off each step as it goes, and you can follow it next to its tab.
      </p>
      <p className="muted">You can check, edit, add, reorder or remove steps while it works: the agent is told on its next step.</p>
      {!features.agentTools && <p className="warn">Install and turn on the Agent Tools module so agents get the task tools.</p>}
    </div>
  );
}

function App() {
  const [st, setSt] = useState(null);
  const [sel, setSel] = useState(null);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    let t;
    setToast((text, bad) => {
      setToastMsg({ text, bad });
      clearTimeout(t);
      t = setTimeout(() => setToastMsg(null), 3500);
    });
  }, []);

  const load = useCallback(() => api('state').then(setSt).catch(() => {}), []);
  useEffect(() => {
    load();
    const offs = [
      on('changed', ({ id, why }) => {
        load();
        if (why === 'plan' && id) setSel(id); // a new plan opens itself
      }),
      on('focus', ({ id }) => (setSel(id), load())),
      on('features', (f) => setSt((s) => (s ? { ...s, features: f } : s))),
    ];
    return () => offs.forEach((f) => f && f());
  }, [load]);

  const lists = st ? st.lists : [];
  useEffect(() => {
    if (!st) return;
    if (sel && lists.some((l) => l.id === sel)) return;
    // the list last opened if it is still going, else the agent's most recently updated list
    const last = st.last && lists.find((l) => l.id === st.last);
    const newest = [...lists].filter((l) => l.status === 'active').sort((x, y) => y.updatedAt - x.updatedAt)[0];
    const pick = (last && last.status === 'active' ? last : null) || newest || last || lists[0];
    setSel(pick ? pick.id : null);
  }, [st]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (sel) api('select', sel).catch(() => {});
  }, [sel]);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (q ? lists.filter((l) => l.title.toLowerCase().includes(q) || base(l.cwd).toLowerCase().includes(q) || l.steps.some((s) => s.text.toLowerCase().includes(q))) : lists), [lists, q]);
  const STALE_MS = 2 * 3600_000;
  const live = (l) => (l.sessionId && st.tabs[l.sessionId]) || Date.now() - l.updatedAt < STALE_MS;
  const active = shown.filter((l) => l.status === 'active' && live(l));
  const stalled = shown.filter((l) => l.status === 'active' && !live(l));
  const finished = shown.filter((l) => l.status !== 'active');

  if (!st) return <div className="boot">Loading…</div>;
  const cur = lists.find((l) => l.id === sel) || null;

  const item = (l) => {
    const { done, total } = prog(l);
    const doing = l.steps.find((s) => s.status === 'doing');
    return (
      <button key={l.id} className={`li ${l.id === sel ? 'on' : ''} is-${l.status}`} onClick={() => setSel(l.id)}>
        <span className="li-top">
          <span className="li-title">{l.title}</span>
          <span className="li-count">
            {done}/{total}
          </span>
        </span>
        <Bar done={done} total={total} />
        <span className="li-meta">
          {l.status === 'active' && doing ? <span className="li-doing">{doing.text}</span> : <span>{[agentName(l.agent), base(l.cwd)].filter(Boolean).join(' · ')}</span>}
          <span className="li-ago">{ago(l.updatedAt)}</span>
        </span>
      </button>
    );
  };

  return (
    <div className="app">
      <aside className="side">
        <div className="side-head">
          <input className="search" placeholder="Search lists" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
          <button
            className="btn icon"
            title="Settings"
            onClick={(e) =>
              setMenu({
                x: e.clientX,
                y: e.clientY + 12,
                items: [
                  { label: st.features.cards ? '✓ Live checklist next to the agent' : 'Live checklist next to the agent', run: () => api('setCards', !st.features.cards) },
                  '-',
                  { label: 'Clear finished lists', danger: true, disabled: !lists.some((l) => l.status !== 'active'), run: () => api('clearFinished') },
                ],
              })
            }
          >
            ⚙
          </button>
        </div>
        <div className="side-scroll">
          {active.length > 0 && <div className="sec">In progress</div>}
          {active.map(item)}
          {stalled.length > 0 && (
            <div className="sec" title="Not finished, and the agent's tab is closed">
              Left unfinished
            </div>
          )}
          {stalled.map(item)}
          {finished.length > 0 && <div className="sec">Finished</div>}
          {finished.map(item)}
          {!shown.length && lists.length > 0 && <div className="side-empty">No list matches.</div>}
        </div>
      </aside>
      <main className="main">{cur ? <ListView list={cur} tab={cur.sessionId ? st.tabs[cur.sessionId] : null} setMenu={setMenu} /> : <Empty features={st.features} />}</main>
      <Menu menu={menu} close={closeMenu} />
      {toastMsg && <div className={`toast ${toastMsg.bad ? 'bad' : ''}`}>{toastMsg.text}</div>}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
