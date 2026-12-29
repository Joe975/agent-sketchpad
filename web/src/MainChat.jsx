import { useState } from 'react';
import { api } from './api.js';
import { ago } from './Dialogs.jsx';
import './main-chat.css';

const clock = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

function chatNote(chat) {
  if (chat.running) return 'working';
  if (chat.checkInAt) return `checks back by ${clock(chat.checkInAt)}`;
  if (chat.lastStatus === 'error') return `failed ${ago(chat.updatedAt)}`;
  if (chat.lastStatus === 'interrupted') return `interrupted ${ago(chat.updatedAt)}`;
  return ago(chat.updatedAt);
}

/** Live counts above the main chat. They come from the server's own records, so they use no agent time. */
export function MainOverview({ chats, status, running, projectsById, onOpenChat, onError }) {
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  const groups = [
    { id: 'working', label: 'Working', items: chats.filter((c) => c.running || c.checkInAt) },
    { id: 'unread', label: 'To read', items: chats.filter((c) => c.unseen && !c.running) },
  ];
  const shown = groups.find((g) => g.id === open);
  const act = async (work) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      onError(error.message);
    } finally {
      setBusy(false);
    }
  };
  const markRead = (items) => act(async () => {
    for (const chat of items) await api(`/api/sessions/${chat.id}/seen`, { method: 'POST' });
  });
  return (
    <div className="main-overview">
      <div className="main-overview-bar">
        {groups.map((g) => (
          <button key={g.id} type="button" className="btn small" aria-pressed={open === g.id} aria-expanded={open === g.id} disabled={!g.items.length && open !== g.id}
            onClick={() => setOpen(open === g.id ? null : g.id)}>{g.label} <b>{g.items.length}</b></button>
        ))}
        {status?.notes && <button type="button" className="btn small" aria-pressed={open === 'notes'} aria-expanded={open === 'notes'}
          onClick={() => setOpen(open === 'notes' ? null : 'notes')}>Notes</button>}
        <span className="main-next-plan">{status?.nextPlanAt ? `Next plan ${clock(status.nextPlanAt)}` : ''}</span>
        <button type="button" className="btn small" disabled={busy || running} onClick={() => act(() => api('/api/main/plan', { method: 'POST' }))}>Plan now</button>
      </div>
      {status?.planError && <p className="error" role="alert">The daily plan could not start: {status.planError}</p>}
      {open === 'notes' && status?.notes && <p className="main-notes">{status.notes}</p>}
      {shown && shown.items.length > 0 && (
        <ul className="main-chats" aria-label={shown.label}>
          {shown.items.map((chat) => (
            <li key={chat.id}>
              <button type="button" className="main-chat-item" onClick={() => onOpenChat(chat.id)}>
                <b>{chat.title}</b>
                <small>{projectsById[chat.projectId]?.name ?? chat.projectId} · {chatNote(chat)}</small>
              </button>
              {shown.id === 'unread' && <button type="button" className="btn small" disabled={busy} aria-label={`Mark ${chat.title} as read`} onClick={() => markRead([chat])}>Mark read</button>}
            </li>
          ))}
          {shown.id === 'unread' && shown.items.length > 1 && <li>
            <button type="button" className="link" disabled={busy} onClick={() => {
              if (window.confirm(`Mark all ${shown.items.length} replies as read?`)) markRead(shown.items);
            }}>Mark all as read</button>
          </li>}
        </ul>
      )}
    </div>
  );
}

const ACTION = { started: 'Started', replied: 'Sent to', stopped: 'Stopped' };

/** What a main chat reply did, and what it suggests doing next. */
export function MainTurnExtras({ turn, onOpenChat, onStart }) {
  const [starting, setStarting] = useState(null);
  const start = async (item) => {
    setStarting(item.id);
    await onStart(turn.id, item.id);
    setStarting(null);
  };
  return (
    <>
      {turn.chats?.length > 0 && <div className="main-links">
        {turn.chats.map((chat) => (
          <button key={chat.id} type="button" className="btn small" onClick={() => onOpenChat(chat.id)}>{ACTION[chat.action]}: {chat.title}</button>
        ))}
      </div>}
      {turn.suggestions?.length > 0 && <ul className="suggestions" aria-label="Suggested next steps">
        {turn.suggestions.map((item) => (
          <li key={item.id} className="suggestion">
            <div className="suggestion-text">
              <b>{item.title}</b>
              <small>{item.projectId} · {item.chatId ? `continues “${item.chatTitle}”` : 'new chat'}</small>
              {item.why && <p>{item.why}</p>}
              <details>
                <summary>What it will say</summary>
                <p className="user-text">{item.text}</p>
              </details>
            </div>
            {item.startedChatId
              ? <button type="button" className="btn small" onClick={() => onOpenChat(item.startedChatId)}>Open</button>
              : <button type="button" className="btn small primary" disabled={Boolean(starting || item.startedAt)} onClick={() => start(item)}>
                {starting === item.id || item.startedAt ? 'Starting…' : 'Start'}
              </button>}
          </li>
        ))}
      </ul>}
    </>
  );
}
