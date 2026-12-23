import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import { fileUrl } from './api.js';
import { IconPen, IconStop } from './icons.jsx';
import { continuationTurn } from '../../shared/continuation.js';
import { VIDEO_PATTERN } from '../../shared/video-files.js';
import Continuation from './Continuation.jsx';
import CheckIn from './CheckIn.jsx';
import { MainTurnExtras } from './MainChat.jsx';
import { ScheduleCard } from './Schedules.jsx';

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Agent text is markdown; raw HTML in it is shown as text, never rendered.
const SAFE_LINK = /^(https?:|mailto:)/i;
const CHAT_LINK = /^chat:([a-z0-9]{6,12}-[0-9a-f]{8})$/; // how the main chat links to other chats
marked.use({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    // Images in agent text would load any URL; show their alt text. Returned images come from the outbox.
    image: ({ text }) => escapeHtml(text),
    // Links open in a new tab; anything but http(s)/mailto is shown as plain text.
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      const chat = CHAT_LINK.exec(href ?? '')?.[1];
      if (chat) return `<a href="?view=sketch&amp;session=${chat}&amp;replies=1" data-chat="${chat}">${inner}</a>`;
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

const dayOf = (ts) => new Date(ts).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });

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

function AgentTurn({ turn, sessionId, agentLabel, onOpenImage, onAnnotate, onReview, onReviewVideo, onCancel, canContinue, scheduled, onOpenChat, onStart }) {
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
      <MainTurnExtras turn={turn} onOpenChat={onOpenChat} onStart={onStart} />
      {turn.images?.length > 0 && (
        <>
          <Images sessionId={sessionId} images={turn.images} onOpen={onOpenImage} />
          <button className="btn small" onClick={() => onAnnotate(fileUrl(sessionId, turn.images[0]))}>
            <IconPen /> Annotate {turn.images.length > 1 ? 'first image' : 'image'}
          </button>
        </>
      )}
      {turn.modelFiles?.map((name) => <button key={name} className="btn small" onClick={() => onReview({ fileName: name, projectId: turn.projectId })}>Open {name.replace(/-[a-z0-9]+-[a-z0-9]+\.(stl|glb)$/i, '')}</button>)}
      {turn.videoFiles?.map((name) => <button key={name} className="btn small" onClick={() => onReviewVideo({ fileName: name, projectId: turn.projectId })}>Review video {name.replace(/-[a-z0-9]+-[a-z0-9]+\.[a-z0-9]+$/i, '')}</button>)}
      {!running && steps.length > 0 && (
        <button className="link" onClick={() => setShowLog((v) => !v)}>
          {showLog ? 'Hide steps' : `Show ${steps.length} step${steps.length === 1 ? '' : 's'}`}
        </button>
      )}
      {canContinue && <Continuation sessionId={sessionId} turn={turn} scheduled={scheduled} />}
    </div>
  );
}

export default function Thread({ session, agentLabels, onOpenImage, onAnnotate, onReview, onReviewVideo, onCancel, onOpenChat, onStart, schedule = null }) {
  const box = useRef(null);
  const end = useRef(null);
  const follow = useRef(true);
  const last = session?.turns.at(-1);
  const lastLen = last?.log?.length ?? 0;
  // Opening a chat or sending a message goes to the newest turn. After that, new steps and the
  // reply only scroll the thread while you are at the bottom, so you can read back meanwhile.
  useEffect(() => {
    follow.current = true;
    toNewest();
  }, [session?.id, session?.turns.length]);
  useEffect(() => {
    if (follow.current) toNewest();
  }, [lastLen, last?.status]);
  function toNewest() {
    // The main chat's plan can be longer than the screen, so a finished reply there opens at its top.
    const top = session?.main && last?.role === 'agent' && last.status !== 'running' ? end.current?.previousElementSibling : null;
    if (top) top.scrollIntoView({ block: 'start' });
    else end.current?.scrollIntoView({ block: 'end' });
  }
  const onScroll = () => {
    const el = box.current;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  if (!session) return null;
  if (!session.turns.length && session.main) {
    return (
      <div className="thread empty">
        <p>Ask what your chats are doing, or tell this one what to start, answer or stop.</p>
        <p className="muted">A plan arrives here each day. Tap <b>Plan now</b> for one straight away.</p>
      </div>
    );
  }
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
    <div className="thread" ref={box} onScroll={onScroll} onClick={(event) => {
      const link = event.target.closest('a[data-chat]');
      if (!link) return;
      event.preventDefault();
      onOpenChat(link.dataset.chat);
    }}>
      {session.turns.map((t, i) => <Fragment key={t.id}>
        {session.main && dayOf(t.createdAt) !== dayOf(session.turns[i - 1]?.createdAt ?? 0) && <div className="day-mark">{dayOf(t.createdAt)}</div>}
        {t.role === 'user' ? (
          <div className="turn user">
            {t.modelReview && <div className="turn-model-review">
              <button className="btn small" onClick={() => onReview({ id: t.modelReview.model, projectId: t.modelReview.projectId })}>{t.modelReview.title}</button>
              <span> {t.modelReview.pins.length} saved pins</span>
            </div>}
            {t.videoReview && <div className="turn-model-review">
              <button className="btn small" onClick={() => onReviewVideo({ id: t.videoReview.video, projectId: t.videoReview.projectId })}>{t.videoReview.title}</button>
              <span> {t.videoReview.notes} video {t.videoReview.notes === 1 ? 'note' : 'notes'}</span>
            </div>}
            <Images sessionId={session.id} images={t.images} onOpen={onOpenImage} />
            {t.files?.length > 0 && <div className="user-files">
              {t.files.map((f) => <a key={f.file} href={fileUrl(session.id, f.file)} target="_blank" rel="noopener noreferrer">{f.name}</a>)}
              {t.files.filter((f) => VIDEO_PATTERN.test(f.file)).map((f) => <button key={`review-${f.file}`} className="btn small" onClick={() => onReviewVideo({ fileName: f.file })}>Review {f.name}</button>)}
            </div>}
            {t.checkIn && <p className="check-in-label">Check-in the agent booked{t.checkIn.reason ? `: sent because ${t.checkIn.reason}` : ''}</p>}
            {t.schedule && <p className="check-in-label">{t.schedule.role === 'plan' ? 'Planning a scheduled task' : 'Scheduled run'}</p>}
            {t.main && <p className="check-in-label">Sent by Sketchpad</p>}
            {t.viaMain && <p className="check-in-label">Sent from the main chat</p>}
            {t.viaLead && <p className="check-in-label">Sent by the chat that started this helper</p>}
            {t.helperReport && <p className="check-in-label">Sent by Sketchpad: results from helpers</p>}
            {t.goal && <p className="check-in-label">Goal</p>}
            {t.handoff && <p className="check-in-label">{t.handoff.fresh ? 'Fresh session with' : 'Handoff to'} {agentLabels[t.handoff.toAgent] ?? t.handoff.toAgent}</p>}
            {t.text && <p className="user-text">{t.text}</p>}
          </div>
        ) : (
          <AgentTurn
            turn={t}
            sessionId={session.id}
            agentLabel={agentLabels[t.agent] ?? t.agent}
            onOpenImage={onOpenImage}
            onAnnotate={onAnnotate}
            onCancel={onCancel}
            onReview={onReview}
            onReviewVideo={onReviewVideo}
            canContinue={t === continueFrom && !session.running}
            scheduled={session.continuation}
            onOpenChat={onOpenChat}
            onStart={onStart}
          />
        )}
      </Fragment>)}
      {schedule && <ScheduleCard key={schedule.id} schedule={schedule} agentLabels={agentLabels} onOpenRun={onOpenChat} inChat />}
      {session.checkIn && <CheckIn sessionId={session.id} checkIn={session.checkIn} running={Boolean(session.running ?? last?.status === 'running')} />}
      <div ref={end} />
    </div>
  );
}
