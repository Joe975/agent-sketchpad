import { groupByLead } from '../../shared/helpers.js';
import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { readDraft, writeDraft } from './drafts.js';
import AttachPicker, { pasteFilesHandler } from './Attachments.jsx';
import AgentOptions, { readChoices, resolveChoice } from './AgentOptions.jsx';
import { IconClose, IconPen, IconPlus, IconSend, IconExpand } from './icons.jsx';

const QUICK = ['Build this', 'What do you think?', 'Fix what I marked', 'Explain this'];

/** Bottom sheet: optional instruction, then send the sketch. */
export function SendSheet({ draftId, preview, reviewAttachment, agentLabel, projectName, models = [], initialChoice = {}, busy, uploadProgress, onSend, onClose }) {
  const [text, setText] = useState(() => readDraft(draftId));
  const changeText = (value) => { setText(value); writeDraft(draftId, value); };
  const [includeSketch, setIncludeSketch] = useState(Boolean(preview));
  const [includeModel, setIncludeModel] = useState(Boolean(reviewAttachment));
  const [picked, setPicked] = useState(initialChoice);
  const [files, setFiles] = useState([]);
  const [goal, setGoal] = useState(false);
  const choice = resolveChoice(models, picked);
  const canSend = !busy && (goal ? text.trim() : (text.trim() || (includeSketch && preview) || (includeModel && reviewAttachment) || files.length));
  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Send to agent">
        <div className="sheet-head">
          <h2>
            Send to {agentLabel} <span className="muted">in {projectName}</span>
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        {reviewAttachment && <label className="review-attachment">
          <input type="checkbox" checked={includeModel} onChange={(e) => setIncludeModel(e.target.checked)} />
          Include {reviewAttachment.title} and {reviewAttachment.kind === 'video' ? 'its notes' : 'saved pins'}
        </label>}
        <div className="send-body">
          {preview && (
            <label className={`preview ${includeSketch ? '' : 'off'}`}>
              <img src={preview} alt="Your sketch" />
              <span>
                <input type="checkbox" checked={includeSketch} onChange={(e) => setIncludeSketch(e.target.checked)} /> Include sketch
              </span>
            </label>
          )}
          <div className="send-text">
            <textarea
              autoFocus
              value={text}
              onChange={(e) => changeText(e.target.value)}
              onPaste={pasteFilesHandler(files, setFiles, busy)}
              placeholder={goal ? 'Describe when the work is done. The agent keeps going until it is.' : 'What should the agent do? (optional with a sketch)'}
              rows={4}
            />
            <AttachPicker files={files} onChange={setFiles} disabled={busy} progress={uploadProgress} />
            <AgentOptions models={models} choice={choice} onChange={setPicked} disabled={busy} />
            <div className="chips">
              {QUICK.map((q) => (
                <button key={q} className="chip-btn" onClick={() => changeText(text ? `${text} ${q}` : q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="send-actions">
          <button type="button" className="btn big goal-toggle" aria-pressed={goal} disabled={busy}
            title="Send as a /goal: the agent keeps working until it is met" onClick={() => setGoal((on) => !on)}>
            Goal
          </button>
          <button className="btn primary big" disabled={!canSend} onClick={() => onSend({ text, includeSketch, includeModel, files, goal, ...choice })}>
            <IconSend /> {busy ? 'Sending…' : goal ? 'Set goal' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function HandoffSheet({ agents, initialAgent, session, busy, running, onSubmit, onClose }) {
  const dialog = useRef(null);
  const [agent, setAgent] = useState(initialAgent);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(null);
  // Handing off to the same harness is mainly for clearing a long context, so start fresh by default.
  const [fresh, setFresh] = useState(initialAgent === session.agent);
  const [error, setError] = useState('');
  const models = agents.find((option) => option.id === agent)?.models ?? [];
  const previous = session.turns.findLast((turn) => turn.agent === agent && turn.projectId === session.projectId);
  const choice = resolveChoice(models, picked ?? previous ?? readChoices()[agent]);

  useEffect(() => {
    const sheet = dialog.current;
    sheet.showModal();
    return () => sheet.close();
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    if (busy || running) return;
    setError('');
    try {
      await onSubmit({ agent, text: text.trim(), ...choice, fresh: Boolean(previous) && fresh });
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <dialog ref={dialog} className="sheet handoff-sheet" aria-labelledby="handoff-title" onCancel={(event) => {
      event.preventDefault();
      if (!busy) onClose();
    }}>
      <form onSubmit={submit}>
        <div className="sheet-head">
          <h2 id="handoff-title">Hand off chat</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close"><IconClose /></button>
        </div>
        <div className="pickers">
          <label>
            Harness
            <select autoFocus value={agent} disabled={busy} onChange={(event) => {
              setAgent(event.target.value);
              setPicked(null);
              setFresh(event.target.value === session.agent);
            }}>
              {agents.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
        </div>
        <AgentOptions models={models} choice={choice} onChange={setPicked} disabled={busy} />
        <label className="handoff-prompt">
          Prompt (optional)
          <textarea rows={3} maxLength={8000} value={text} onChange={(event) => setText(event.target.value)} readOnly={busy} />
        </label>
        {previous && <label className="handoff-fresh">
          <input type="checkbox" checked={fresh} disabled={busy} onChange={(event) => setFresh(event.target.checked)} />
          <span>Fresh session<small>Don't resume the old session, so its long context is dropped. The agent reads this chat's history file instead.</small></span>
        </label>}
        {agent !== session.agent && session.queue?.length > 0 && <p className="muted">Queued messages will use this harness, model and effort.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="btn big primary" disabled={busy || running}>
          {busy ? 'Handing off…' : running ? 'Waiting for the reply' : 'Start handoff'}
        </button>
      </form>
    </dialog>
  );
}

/** First visit from a new device: enter the PIN the PC printed. */
export function PairScreen({ onPaired }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const submit = async (value) => {
    try {
      await api('/api/pair', { method: 'POST', body: { pin: value } });
      onPaired();
    } catch (err) {
      setError(err.message);
      setPin('');
    }
  };
  const press = (d) => {
    setError('');
    const next = (pin + d).slice(0, 6);
    setPin(next);
    if (next.length === 6) submit(next);
  };
  return (
    <div className="pair">
      <h1>Pair this tablet</h1>
      <p className="muted">
        Enter the 6-digit PIN shown where the sketchpad server runs. Need a new one? Run <code>npm run pin</code> on the PC.
      </p>
      <div className="pin-display" aria-live="polite">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={i < pin.length ? 'filled' : ''}>
            {pin[i] ?? ''}
          </span>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Delete">
          ⌫
        </button>
        <button onClick={() => press('0')}>0</button>
        <span />
      </div>
    </div>
  );
}

/** The oldest pending permission request, full screen, until answered. */
export function ApprovalModal({ approval, agentLabel, sessionTitle, count, onAnswer }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    navigator.vibrate?.([80, 60, 80]);
    setBusy(false);
  }, [approval.id]);
  const answer = async (allow, always = false) => {
    setBusy(true);
    await onAnswer(approval.id, allow, always);
    setBusy(false); // still here if the answer didn't get through
  };
  return (
    <div className="overlay approval-overlay">
      <div className="approval" role="alertdialog" aria-label="Permission request">
        <p className="muted">
          {sessionTitle ? `${sessionTitle} · ` : ''}
          {count > 1 ? `${count} requests waiting` : 'Permission request'}
        </p>
        <h2>
          {agentLabel} wants to {approval.app ? 'control' : 'use'} <b>{approval.app ?? approval.toolName}</b>{approval.app && ' on the PC'}
        </h2>
        <pre className="approval-detail">{approval.detail || JSON.stringify(approval.input, null, 2)}</pre>
        <div className="approval-actions">
          <button className="btn big danger" disabled={busy} onClick={() => answer(false)}>
            Deny
          </button>
          <button className="btn big primary" disabled={busy} onClick={() => answer(true)}>
            Allow
          </button>
          {approval.always && (
            <button className="btn big" disabled={busy} onClick={() => answer(true, true)}>
              {approval.alwaysLabel ?? 'Always allow'}
            </button>
          )}
        </div>
        {approval.app && (
          <p className="muted approval-always">
            {approval.appRemembered ? 'You are asked once per app.' : 'This holds until the current reply ends.'} After Allow, {agentLabel} can see and click in {approval.app}{approval.appRemembered ? ' from any chat. Remove it under Allowed without asking on any project page.' : '.'}
          </p>
        )}
        {approval.always && (
          <p className="muted approval-always">
            {approval.alwaysLabel ? 'It' : 'Always allow'} skips this prompt for {approval.always} in {approval.projectId}. Remove it under Allowed
            without asking on the project page.
          </p>
        )}
      </div>
    </div>
  );
}

export function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ts).toLocaleDateString();
}

/** Left drawer: sessions list, new session, rename, delete, fullscreen. */
export function SessionDrawer({ sessions, currentId, projectsById, onPick, onNew, onRename, onDelete, onClose }) {
  return (
    <div className="overlay" onClick={onClose}>
      <aside className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h2>Sketches</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        <button className="btn primary" onClick={onNew}>
          <IconPlus /> New sketch
        </button>
        <ul className="session-list">
          {groupByLead(sessions).flatMap(({ session, helpers }) => [session, ...helpers.map((h) => ({ ...h, nested: true }))]).map((s) => (
            <li key={s.id} className={[s.id === currentId && 'current', s.nested && 'helper-session'].filter(Boolean).join(' ')}>
              <button className="session-item" onClick={() => onPick(s.id)}>
                <span className="title">{s.title}</span>
                <span className="meta">
                  {projectsById[s.projectId]?.name ?? s.projectId} · {s.running ? 'working…' : ago(s.updatedAt)}
                </span>
              </button>
              {s.id === currentId && (
                <span className="session-actions">
                  <button className="link" onClick={() => onRename(s)}>
                    <IconPen /> Rename
                  </button>
                  <button className="link danger" onClick={() => onDelete(s)}>
                    Delete
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
        <button
          className="btn ghost"
          onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())}
        >
          <IconExpand /> Full screen
        </button>
      </aside>
    </div>
  );
}

export function ImageViewer({ url, onAnnotate, onClose }) {
  const [actual, setActual] = useState(false);
  return (
    <div className="overlay viewer" onClick={onClose}>
      <div className="viewer-bar" onClick={(e) => e.stopPropagation()}>
        <button className="btn primary" onClick={() => onAnnotate(url)}>
          <IconPen /> Annotate
        </button>
        <button className="btn ghost light" onClick={() => setActual((v) => !v)}>
          {actual ? 'Fit' : '100%'}
        </button>
        <a className="btn ghost light" href={url} target="_blank" rel="noreferrer">
          Open
        </a>
        <button className="icon-btn light" onClick={onClose} aria-label="Close">
          <IconClose />
        </button>
      </div>
      <div className={`viewer-img ${actual ? 'actual' : ''}`} onClick={(e) => e.stopPropagation()}>
        <img src={url} alt="" />
      </div>
    </div>
  );
}
