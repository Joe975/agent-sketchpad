import { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import { fileUrl } from './api.js';
import { IconPen, IconStop } from './icons.jsx';
import { continuationTurn } from '../../shared/continuation.js';
import Continuation from './Continuation.jsx';
import CheckIn from './CheckIn.jsx';

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Agent text is markdown; raw HTML in it is shown as text, never rendered.
const SAFE_LINK = /^(https?:|mailto:)/i;
marked.use({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    // Images in agent text would load any URL; show their alt text. Returned images come from the outbox.
    image: ({ text }) => escapeHtml(text),
    // Links open in a new tab; anything but http(s)/mailto is shown as plain text.
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      if (!SAFE_LINK.test(href ?? '')) return inner;
      const tip = title ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(href)}"${tip} target="_blank" rel="noopener noreferrer">${inner}</a>`;
    },
  },
  gfm: true,
  breaks: true,
});

function Markdown({ text }) {
  const html = useMemo(() => marked.parse(text || '', { async: false }), [text]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}

const STATUS_LABEL = {
  running: 'Working',
  done: 'Done',
  error: 'Error',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
};

function timeOf(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function LogLine({ ev, full }) {
  if (ev.type === 'tool') return <li className="log-tool"><b>{ev.name}</b> {ev.detail}</li>;
  if (ev.type === 'denied') return <li className="log-denied"><b>Blocked {ev.name}</b> {ev.detail}</li>;
  if (ev.type === 'error') return <li className="log-error">{ev.message}</li>;
  if (ev.type === 'text') return <li className={`log-text${full ? ' full' : ''}`}><Markdown text={ev.text} /></li>;
  return null;
}

function Images({ sessionId, images, onOpen }) {
  if (!images?.length) return null;
  return (
    <div className="thumbs">
      {images.map((name) => (
        <button key={name} className="thumb" onClick={() => onOpen(fileUrl(sessionId, name))}>
          <img src={fileUrl(sessionId, name)} alt="" loading="lazy" />
        </button>
      ))}
    </div>
  );
}

/** The step list: scrolls by touch, follows new steps unless you scroll up, and expands to most of the screen. */
function TraceLog({ steps, running }) {
  const [expanded, setExpanded] = useState(false);
  const box = useRef(null);
  const follow = useRef(true);
  const onScroll = () => {
    const el = box.current;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };
  useEffect(() => {
    const el = box.current;
    if (running && follow.current && el) el.scrollTop = el.scrollHeight;
  }, [steps.length, running, expanded]);
  return (
    <div className="trace">
      <ul ref={box} className={`log${expanded ? ' expanded' : ''}`} onScroll={onScroll} tabIndex={0} aria-label="Agent steps">
        {steps.map((ev, i) => (
          <LogLine key={i} ev={ev} full={running && i === steps.length - 1} />
        ))}
      </ul>
      <button type="button" className="link trace-toggle" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
        {expanded ? 'Collapse steps' : 'Expand steps'}
      </button>
    </div>
  );
}

function AgentTurn({ turn, sessionId, agentLabel, onOpenImage, onAnnotate, onReview, onCancel, canContinue, scheduled }) {
  const [showLog, setShowLog] = useState(false);
  const running = turn.status === 'running';
  const steps = turn.log.filter((e) => e.type !== 'result');
  return (
    <div className={`turn agent status-${turn.status}`}>
      <div className="turn-head">
        <span className="who">{agentLabel}</span>
        {(turn.model || turn.effort) && <span className="model-tag">{[turn.model, turn.effort].filter(Boolean).join(' · ')}</span>}
        <span className={`chip chip-${turn.status}`}>{running && <span className="spinner" />}{STATUS_LABEL[turn.status] ?? turn.status}</span>
        <span className="time">{timeOf(turn.createdAt)}</span>
        {running && (
          <button className="btn small ghost" onClick={onCancel}>
            <IconStop /> Stop
          </button>
        )}
      </div>
      {(running || showLog) && steps.length > 0 && <TraceLog steps={steps} running={running} />}
      {!running && turn.text && <Markdown text={turn.text} />}
      {turn.images?.length > 0 && (
        <>
          <Images sessionId={sessionId} images={turn.images} onOpen={onOpenImage} />
          <button className="btn small" onClick={() => onAnnotate(fileUrl(sessionId, turn.images[0]))}>
            <IconPen /> Annotate {turn.images.length > 1 ? 'first image' : 'image'}
          </button>
        </>
      )}
      {turn.modelFiles?.map((name) => <button key={name} className="btn small" onClick={() => onReview({ fileName: name, projectId: turn.projectId })}>Open {name.replace(/-[a-z0-9]+-[a-z0-9]+\.stl$/i, '')}</button>)}
      {!running && steps.length > 0 && (
        <button className="link" onClick={() => setShowLog((v) => !v)}>
          {showLog ? 'Hide steps' : `Show ${steps.length} steps`}
        </button>
      )}
      {canContinue && <Continuation sessionId={sessionId} turn={turn} scheduled={scheduled} />}
    </div>
  );
}

export default function Thread({ session, agentLabels, onOpenImage, onAnnotate, onReview, onCancel }) {
  const end = useRef(null);
  const last = session?.turns.at(-1);
  const lastLen = last?.log?.length ?? 0;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [session?.id, session?.turns.length, lastLen, last?.status]);

  if (!session) return null;
  if (!session.turns.length) {
    return (
      <div className="thread empty">
        <p>Sketch something, then tap <b>Send</b>.</p>
        <p className="muted">Replies, screenshots and renders from the agent show up here. Tap a picture to annotate it and send it back.</p>
      </div>
    );
  }
  const continueFrom = continuationTurn(session);
  return (
    <div className="thread">
      {session.turns.map((t) =>
        t.role === 'user' ? (
          <div key={t.id} className="turn user">
            {t.modelReview && <div className="turn-model-review">
              <button className="btn small" onClick={() => onReview({ id: t.modelReview.model, projectId: t.modelReview.projectId })}>{t.modelReview.title}</button>
              <span> {t.modelReview.pins.length} saved pins</span>
            </div>}
            <Images sessionId={session.id} images={t.images} onOpen={onOpenImage} />
            {t.files?.length > 0 && <div className="user-files">
              {t.files.map((f) => <a key={f.file} href={fileUrl(session.id, f.file)} target="_blank" rel="noopener noreferrer">{f.name}</a>)}
            </div>}
            {t.checkIn && <p className="check-in-label">Check-in the agent booked{t.checkIn.reason ? `: sent because ${t.checkIn.reason}` : ''}</p>}
            {t.goal && <p className="check-in-label">Goal</p>}
            {t.handoff && <p className="check-in-label">{t.handoff.fresh ? 'Fresh session with' : 'Handoff to'} {agentLabels[t.handoff.toAgent] ?? t.handoff.toAgent}</p>}
            {t.text && <p className="user-text">{t.text}</p>}
          </div>
        ) : (
          <AgentTurn
            key={t.id}
            turn={t}
            sessionId={session.id}
            agentLabel={agentLabels[t.agent] ?? t.agent}
            onOpenImage={onOpenImage}
            onAnnotate={onAnnotate}
            onCancel={onCancel}
            onReview={onReview}
            canContinue={t === continueFrom && !session.running}
            scheduled={session.continuation}
          />
        ),
      )}
      {session.checkIn && <CheckIn sessionId={session.id} checkIn={session.checkIn} running={Boolean(session.running ?? last?.status === 'running')} />}
      <div ref={end} />
    </div>
  );
}
