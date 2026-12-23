import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, setUnauthorizedHandler, fileUrl } from './api.js';
import { useLive } from './live.js';
import Canvas from './Canvas.jsx';
import Thread from './Thread.jsx';
import WorkspaceLeases from './WorkspaceLeases.jsx';
import HardwareUsage from './HardwareUsage.jsx';
import SubscriptionUsage from './SubscriptionUsage.jsx';
import AgentOptions, { hasOptions, readChoices, rememberChoice, resolveChoice } from './AgentOptions.jsx';
import SheetGrip, { readSheetHeight } from './SheetGrip.jsx';
import { ContextMeter } from './ContextMeter.jsx';
import QueueList from './QueueList.jsx';
import { AttachButton, AttachChips, readAttachments, pasteFilesHandler } from './Attachments.jsx';
import { SendSheet, HandoffSheet, PairScreen, ApprovalModal, SessionDrawer, ImageViewer } from './Dialogs.jsx';
import { IconMenu, IconSend, IconImage, IconMonitor, IconChat, IconSun, IconMoon } from './icons.jsx';
import { applyTheme, readTheme } from './theme.js';
import { projectPage, readPage, writePage } from './navigation.js';
import { copyText } from './copy-text.js';
import { chatRef } from '../../shared/chat-ref.js';

const LS_SESSION = 'sketchpad.session';
const LS_DEFAULTS = 'sketchpad.defaults';
const Models = lazy(() => import('./Models.jsx'));
const Projects = lazy(() => import('./Projects.jsx'));

function readDefaults() {
  try {
    return JSON.parse(localStorage.getItem(LS_DEFAULTS)) ?? {};
  } catch {
    return {};
  }
}

export default function App() {
  const [authed, setAuthed] = useState(null);
  const [config, setConfig] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [session, setSession] = useState(null);
  const [approvals, setApprovals] = useState([]);
  const [canvasEmpty, setCanvasEmpty] = useState(true);
  const [page, setPage] = useState(() => ({ view: 'sketch', threadOpen: window.innerWidth >= 900 }));
  const { view, threadOpen } = page;
  const [unseen, setUnseen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sendPreview, setSendPreview] = useState(undefined); // undefined = sheet closed
  const [handoffTarget, setHandoffTarget] = useState(null);
  const [sending, setSending] = useState(false);
  const [replyDraft, setReplyDraft] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [toast, setToast] = useState(null);
  const [theme, setTheme] = useState(readTheme);
  const [modelsOpened, setModelsOpened] = useState(false);
  const [reviewAttachment, setReviewAttachment] = useState(null);
  const [sketchModel, setSketchModel] = useState(null);
  const appRef = useRef(null);
  const panelRef = useRef(null);
  const [sheetHeight] = useState(readSheetHeight);
  const modelRef = useRef(null);
  const canvasRef = useRef(null);
  const fileInput = useRef(null);
  const navigation = useRef(0);
  const sessionIdRef = useRef(null);
  sessionIdRef.current = session?.id ?? null;
  const sessionRef = useRef(null);
  sessionRef.current = session;
  const threadOpenRef = useRef(threadOpen);
  threadOpenRef.current = threadOpen;
  const showSession = view === 'sketch' || view === 'models';
  const hasReplyForm = Boolean(authed && threadOpen && showSession && session?.turns.length);

  useEffect(() => applyTheme(theme), [theme]);
  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));

  useEffect(() => {
    const app = appRef.current;
    const viewport = window.visualViewport;
    if (!hasReplyForm || !app || !viewport) return;

    const reset = () => {
      app.style.removeProperty('--visible-height');
      app.style.removeProperty('--visible-top');
    };
    const fit = () => {
      if (viewport.scale !== 1 || viewport.height === 0) {
        reset();
        return;
      }
      // A keyboard can shrink and pan the visible area without resizing the layout.
      app.style.setProperty('--visible-height', `${viewport.height}px`);
      app.style.setProperty('--visible-top', `${Math.max(0, viewport.pageTop)}px`);
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    window.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
      window.removeEventListener('scroll', fit);
      reset();
    };
  }, [hasReplyForm]);

  const flash = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3500);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setAuthed(false));
    api('/api/auth').then((r) => setAuthed(r.authed), () => setAuthed(false));
  }, []);

  const refreshSessions = useCallback(() => api('/api/sessions').then(setSessions), []);

  const showPage = useCallback((next, s, mode = 'push') => {
    navigation.current += 1;
    writePage(next, s, mode);
    setPage(next);
    if (next.view === 'models') setModelsOpened(true);
    setDrawerOpen(false);
    setSendPreview(undefined);
    setHandoffTarget(null);
    setViewer(null);
  }, []);

  const openSession = useCallback(async (id, next, mode) => {
    if (sessionRef.current?.id === id) {
      showPage(next, sessionRef.current, mode);
      return;
    }
    const pending = ++navigation.current;
    try {
      await modelRef.current?.save();
      if (pending !== navigation.current) return;
      const s = await api(`/api/sessions/${encodeURIComponent(id)}`);
      if (pending !== navigation.current) return;
      localStorage.setItem(LS_SESSION, s.id);
      sessionIdRef.current = s.id;
      setSession(s);
      setSketchModel(null);
      showPage(next, s, mode);
    } catch (error) {
      if (pending === navigation.current) throw error;
    }
  }, [showPage]);

  const createSession = useCallback(async (cfg) => {
    const d = readDefaults();
    const projectId = cfg.projects.some((p) => p.id === d.projectId) ? d.projectId : cfg.projects[0].id;
    const agent = cfg.agents.some((a) => a.id === d.agent) ? d.agent : cfg.agents[0]?.id;
    const s = await api('/api/sessions', { method: 'POST', body: { projectId, agent } });
    await refreshSessions();
    return s;
  }, [refreshSessions]);

  const restorePage = useCallback(async (cfg, list) => {
    const last = sessionIdRef.current ?? localStorage.getItem(LS_SESSION);
    const fallback = list.find((s) => s.id === last) ?? list[0];
    const wide = window.innerWidth >= 900;
    const { sessionId, ...next } = readPage(window.location.search, cfg, fallback?.projectId, wide);
    let destination = next;
    if (sessionId) {
      try {
        await openSession(sessionId, next, 'replace');
        return;
      } catch (error) {
        if (error.status !== 404) throw error;
        flash('That conversation is unavailable.');
        destination = cfg.projectControl ? projectPage(next.projectId) : { view: 'sketch', threadOpen: wide };
      }
    }
    const available = fallback?.id === sessionId ? list.find((s) => s.id !== sessionId) : fallback;
    const s = available ?? await createSession(cfg);
    await openSession(s.id, destination, 'replace');
  }, [createSession, flash, openSession]);

  // Initial load once paired.
  useEffect(() => {
    if (!authed) return;
    (async () => {
      const [cfg, list, pendingApprovals] = await Promise.all([
        api('/api/config'), api('/api/sessions'), api('/api/approvals'),
      ]);
      setConfig(cfg);
      setSessions(list);
      setApprovals(pendingApprovals);
      if (cfg.agents.length) await restorePage(cfg, list);
    })().catch((err) => flash(err.message));
  }, [authed, flash, restorePage]);

  useEffect(() => {
    if (!authed || !config || !session?.id) return;
    const restore = () => restorePage(config, sessions).catch((error) => {
      writePage(page, sessionRef.current, 'replace');
      flash(error.message);
    });
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [authed, config, flash, page, restorePage, session?.id, sessions]);

  useEffect(() => {
    // A project change in the sketch modifies the session itself.
    if (session && showSession && new URLSearchParams(window.location.search).get('session') === session.id) {
      writePage(page, session, 'replace');
    }
  }, [page, session?.id, session?.projectId, showSession]);

  const onMessage = useCallback(
    (msg) => {
      if (msg.type === 'hello') setApprovals(msg.approvals);
      else if (msg.type === 'approval.request') setApprovals((a) => [...a.filter((x) => x.id !== msg.approval.id), msg.approval]);
      else if (msg.type === 'approval.resolved') setApprovals((a) => a.filter((x) => x.id !== msg.id));
      else if (msg.type === 'session') {
        const s = msg.session;
        if (s.id === sessionIdRef.current) {
          const was = sessionRef.current?.turns.at(-1);
          const now = s.turns.at(-1);
          if (was?.status === 'running' && now?.id === was.id && now.status !== 'running') {
            navigator.vibrate?.(120); // reply arrived
            if (!threadOpenRef.current) setUnseen(true);
          }
          setSession((current) => current?.id === s.id ? s : current);
        }
        setSessions((list) => {
          const others = list.filter((x) => x.id !== s.id);
          // An older server sends no summary; build one so the list never holds a hole.
          const entry = msg.summary ?? {
            id: s.id, title: s.title, projectId: s.projectId, agent: s.agent, createdAt: s.createdAt, updatedAt: s.updatedAt,
            running: s.running, lastStatus: s.turns.at(-1)?.status ?? null, unseen: false, context: null, flagged: Boolean(s.flagged),
          };
          return [entry, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
        });
      } else if (msg.type === 'run.event') {
        if (msg.sessionId !== sessionIdRef.current || msg.event.type === 'session') return;
        setSession((s) => {
          if (s?.id !== msg.sessionId) return s;
          const turns = s.turns.map((t) => {
            if (t.id !== msg.turnId) return t;
            return msg.event.type === 'usage' ? { ...t, context: msg.event.context } : { ...t, log: [...t.log, msg.event] };
          });
          return { ...s, turns };
        });
      } else if (msg.type === 'session.deleted') {
        setSessions((list) => list.filter((x) => x.id !== msg.sessionId));
      }
    },
    [],
  );

  // After a reconnect, catch up on anything missed.
  const onOpen = useCallback(() => {
    refreshSessions().catch(() => {});
    const current = sessionRef.current;
    if (current) {
      api(`/api/sessions/${current.id}`).then((s) => setSession((active) => active === current ? s : active), () => {});
    }
  }, [refreshSessions]);

  const liveStatus = useLive({ enabled: Boolean(authed), onMessage, onOpen });

  const openUnseen = view === 'sketch' && threadOpen && sessions.find((x) => x.id === session?.id)?.unseen;
  useEffect(() => {
    if (openUnseen) api(`/api/sessions/${session.id}/seen`, { method: 'POST' }).catch(() => {});
  }, [openUnseen, session?.id]);

  useEffect(() => {
    if (threadOpen) setUnseen(false);
  }, [threadOpen, session?.turns.length]);

  const agentLabels = useMemo(() => Object.fromEntries((config?.agents ?? []).map((a) => [a.id, a.label])), [config]);
  const projectsById = useMemo(() => Object.fromEntries((config?.projects ?? []).map((p) => [p.id, p])), [config]);

  const patchSession = async (body) => {
    try {
      await modelRef.current?.save();
      const s = await api(`/api/sessions/${session.id}`, { method: 'PATCH', body });
      if (sessionIdRef.current !== s.id) return;
      setSession(s);
      localStorage.setItem(LS_DEFAULTS, JSON.stringify({ projectId: s.projectId, agent: s.agent }));
      if (body.projectId) setSketchModel(null);
      return s;
    } catch (err) {
      flash(err.message);
    }
  };

  const openSend = async () => {
    try {
      if (view === 'models') {
        const prepared = await modelRef.current?.prepare();
        if (!prepared) throw new Error('Choose a model before sending.');
        setReviewAttachment(prepared.model);
        setSendPreview(prepared.preview);
      } else {
        setReviewAttachment(sketchModel);
        setSendPreview((await canvasRef.current?.exportPng()) ?? null);
      }
    } catch (err) {
      flash(`Could not export sketch: ${err.message}`);
    }
  };

  const submitTurn = async (body, action = 'turns') => {
    const { userTurn, turn } = await api(`/api/sessions/${session.id}/${action}`, { method: 'POST', body });
    // The WebSocket may have already delivered this turn, including its final reply.
    setSession((s) => s?.id === session.id && !s.turns.some((t) => t.id === turn.id)
      ? { ...s, agent: userTurn.handoff?.toAgent ?? s.agent, running: true, turns: [...s.turns, userTurn, turn] }
      : s);
  };

  const send = async ({ text, includeSketch, model, effort, includeModel, files, goal }) => {
    const startedAt = navigation.current;
    setSending(true);
    try {
      await submitTurn({
        text, image: includeSketch && sendPreview ? sendPreview : undefined, model, effort, goal: goal || undefined,
        attachments: files?.length ? await readAttachments(files) : undefined,
        reviewModelId: includeModel ? reviewAttachment?.id : undefined,
        reviewModelHash: includeModel ? reviewAttachment?.modelHash : undefined,
        reviewRevision: includeModel ? reviewAttachment?.reviewRevision : undefined,
      });
      rememberChoice(session.agent, { model, effort });
      if (startedAt === navigation.current) showPage({ ...page, threadOpen: true }, sessionRef.current, 'replace');
    } catch (err) {
      flash(err.message);
    } finally {
      setSending(false);
    }
  };

  const annotate = async (url) => {
    setViewer(null);
    const replace = !canvasRef.current?.isEmpty() ? window.confirm('Replace the canvas with this image? Undo brings your sketch back.') : true;
    if (!replace) return false;
    showPage({ view: 'sketch', threadOpen: threadOpen && window.innerWidth >= 900 }, session);
    setSketchModel(null);
    try {
      await canvasRef.current.placeImage(url, { replace: true });
      return true;
    } catch (err) {
      flash(`Could not load image: ${err.message}`);
    }
  };

  const importImage = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    showPage({ view: 'sketch', threadOpen }, session);
    setSketchModel(null);
    try {
      await canvasRef.current.placeImage(file, { replace: canvasRef.current.isEmpty() });
    } catch (err) {
      flash(`Could not load image: ${err.message}`);
    }
  };

  const desktopShot = async () => {
    const startedAt = navigation.current;
    flash('Taking a screenshot of the PC…');
    try {
      const { file } = await api(`/api/sessions/${session.id}/screenshot`, { method: 'POST' });
      if (startedAt === navigation.current) await annotate(fileUrl(session.id, file));
    } catch (err) {
      flash(`Screenshot failed: ${err.message}`);
    }
  };

  const answerApproval = async (id, allow, always = false) => {
    try {
      await api(`/api/approvals/${id}`, { method: 'POST', body: { allow, always } });
    } catch (err) {
      flash(err.message);
    }
    setApprovals((a) => a.filter((x) => x.id !== id));
  };

  const openModel = async ({ id, projectId, fileName }) => {
    const startedAt = navigation.current;
    try {
      if (fileName) {
        if (projectId && projectId !== session.projectId && !await patchSession({ projectId })) return;
        const list = await api(`/api/sessions/${session.id}/models`);
        id = list.find((m) => m.description?.endsWith(fileName))?.id;
        if (!id) { flash('That returned model is unavailable. Refresh the Models list.'); return; }
      }
      const saved = await patchSession({ ...(projectId ? { projectId } : {}), reviewModelId: id });
      if (!saved || startedAt !== navigation.current) return;
      showPage({ view: 'models', threadOpen: threadOpen && window.innerWidth >= 900 }, saved);
    } catch (err) {
      flash(err.message);
    }
  };

  if (authed === null) return <div className="loading">Loading…</div>;
  if (!authed) return <PairScreen onPaired={() => setAuthed(true)} />;
  if (!config) return <div className="loading">Loading…</div>;
  if (!config.agents.length) return <div className="loading">No agents are enabled in sketchpad.config.json.</div>;
  if (!session) return <div className="loading">Loading…</div>;

  const running = session.running ?? session.turns.at(-1)?.status === 'running';
  const agentModels = config.agents.find((agent) => agent.id === session.agent)?.models ?? [];
  const replyKey = `${session.id}:${session.projectId}:${session.agent}`;
  const reply = replyDraft?.key === replyKey ? replyDraft : null;
  const replyText = reply?.text ?? '';
  const replyFiles = reply?.files ?? [];
  const replyGoal = Boolean(reply?.goal);
  const canReply = replyGoal ? Boolean(replyText.trim()) : Boolean(replyText.trim() || replyFiles.length);
  const previous = session.turns.findLast((turn) => turn.agent === session.agent && turn.projectId === session.projectId);
  const replyChoice = resolveChoice(agentModels, reply?.choice ?? previous);
  const updateReply = (changes) => setReplyDraft({ ...reply, key: replyKey, ...changes });
  const sendReply = async (event) => {
    event.preventDefault();
    if (!canReply || sending) return;
    setSending(true);
    try {
      const body = { text: replyText.trim(), ...replyChoice, goal: replyGoal || undefined, attachments: replyFiles.length ? await readAttachments(replyFiles) : undefined };
      if (running || session.queue?.length) await api(`/api/sessions/${session.id}/queue`, { method: 'POST', body });
      else await submitTurn(body);
      setReplyDraft((draft) => draft === replyDraft ? null : draft);
    } catch (err) {
      flash(err.message);
    } finally {
      setSending(false);
    }
  };
  const sessionContext = session.turns.findLast((turn) => turn.agent === session.agent && turn.projectId === session.projectId && turn.context)?.context;
  const openHandoff = (target) => setHandoffTarget(target ?? config.agents.find((agent) => agent.id !== session.agent)?.id ?? session.agent);
  const handoff = async ({ agent, text, model, effort, fresh }) => {
    const startedAt = navigation.current;
    setSending(true);
    try {
      await submitTurn({ agent, text, model, effort, fresh, fromTurnId: session.turns.at(-1).id }, 'handoff');
      rememberChoice(agent, { model, effort });
      if (startedAt === navigation.current) setHandoffTarget(null);
    } finally {
      setSending(false);
    }
  };
  const removeQueued = (queueId) => api(`/api/sessions/${session.id}/queue/${queueId}`, { method: 'DELETE' }).catch((err) => flash(err.message));
  const approval = approvals[0];
  const approvalSession = approval && sessions.find((s) => s.id === approval.sessionId);
  const showProjects = view === 'projects';
  const openRun = async (id) => {
    try {
      await openSession(id, { view: 'sketch', threadOpen: true });
    } catch (error) {
      flash(error.message);
    }
  };
  const changeView = (next) => {
    if (next === view) return;
    if (next === 'projects') {
      showPage(projectPage(session.projectId), session);
      return;
    }
    const keepReplies = showSession ? threadOpen : session.turns.length > 0 || window.innerWidth >= 900;
    showPage({ view: next, threadOpen: keepReplies && (next !== 'models' || window.innerWidth >= 900) }, session);
  };

  return (
    <div ref={appRef} className={`app ${threadOpen ? 'thread-open' : ''}`}>
      <header className={`topbar${config.projectControl ? ' tablet-header' : ''}${showSession ? ' has-session' : ''}`}>
        {showSession && <button className="icon-btn" onClick={() => setDrawerOpen(true)} aria-label="Sketches">
          <IconMenu />
        </button>}
        <span className={`dot ${liveStatus}`} title={liveStatus} />
        {showSession ? <span className="session-title">{session.title}</span> : <span className="project-app-title">Sketchpad</span>}
        <div className="header-usage-widgets">
          <HardwareUsage machineName={config.machineName} />
          {config.leases && <WorkspaceLeases />}
          {config.subscriptionUsage && <SubscriptionUsage canRefresh={config.subscriptionUsageRefresh} />}
        </div>
        <button className="icon-btn theme-btn" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
          {theme === 'dark' ? <IconSun /> : <IconMoon />}
        </button>
        <div className="view-switch" role="group" aria-label="Workspace view">
          {config.projectControl && <button className="btn small" aria-pressed={showProjects} onClick={() => changeView('projects')}>Projects</button>}
          <button className="btn small" aria-pressed={view === 'sketch'} onClick={() => changeView('sketch')}>Sketch</button>
          <button className="btn small" aria-pressed={view === 'models'} onClick={() => changeView('models')}>Models</button>
        </div>
        {showSession && <>
        <select value={session.projectId} onChange={(e) => patchSession({ projectId: e.target.value })} disabled={running} aria-label="Project">
          {config.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select value={session.agent} onChange={(e) => {
          if (session.turns.length) openHandoff(e.target.value);
          else patchSession({ agent: e.target.value });
        }} disabled={running || sending} aria-label="Agent">
          {config.agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
        <button className="icon-btn" onClick={() => fileInput.current.click()} aria-label="Import image" title="Import image">
          <IconImage />
        </button>
        <button className="icon-btn desktop-shot" onClick={desktopShot} aria-label="Screenshot the PC" title="Screenshot the PC">
          <IconMonitor />
        </button>
        <button className={`icon-btn ${unseen ? 'badge' : ''}`} onClick={() => showPage({ ...page, threadOpen: !threadOpen }, session)} aria-label="Replies" aria-pressed={threadOpen} title="Replies">
          <IconChat />
        </button>
        <button className="btn primary send-btn" onClick={openSend} disabled={running || sending}>
          <IconSend /> {running ? 'Working…' : 'Send'}
        </button>
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={importImage} />
        </>}
      </header>

      <main className="workspace">
        {showProjects && (
          <Suspense fallback={<div className="loading">Loading projects…</div>}>
            <Projects projects={config.projects} agents={config.agents} agentLabels={agentLabels}
              sessions={sessions} selected={page.projectId} onSelect={(id) => showPage(projectPage(id), session)} onOpenRun={openRun}
              onStarted={() => refreshSessions().catch((error) => flash(error.message))} />
          </Suspense>
        )}
        <div className="sketch-space" hidden={view !== 'sketch'}><Canvas key={session.id} ref={canvasRef} theme={theme} sessionId={session.id} onEmptyChange={setCanvasEmpty} /></div>
        {modelsOpened && <div className="model-space" hidden={view !== 'models'}>
          <Suspense fallback={<div className="loading">Loading model tools…</div>}>
            <Models key={`${session.id}:${session.projectId}`} ref={modelRef} theme={theme} session={session} active={view === 'models'}
              examples={config.modelExamples ?? []} onSelect={(id) => openModel({ id })} onExample={openModel}
              onSketch={async (image, model) => {
                if (await annotate(image)) setSketchModel(model);
              }} />
          </Suspense>
        </div>}
        {threadOpen && showSession && (
          <section className="panel" ref={panelRef} style={sheetHeight ? { '--sheet-h': `${sheetHeight}px` } : undefined}>
            <SheetGrip panelRef={panelRef} />
            {session.turns.length > 0 && (
              <div className="panel-context">
                {sessionContext && <div className="panel-context-meter"><span>Context window</span><ContextMeter context={sessionContext} detail /></div>}
                <button type="button" className="btn small chat-ref-button" title={`Copies "${chatRef(session)}". Paste it into another chat and that agent gets this chat's history.`}
                  onClick={async () => flash(await copyText(chatRef(session)) ? `Copied ${chatRef(session)}` : `Copy failed. Reference: ${chatRef(session)}`)}>
                  Copy ref
                </button>
                <button type="button" className="btn small handoff-button" onClick={() => openHandoff()} disabled={running || sending}
                  title={running ? 'Wait for the reply or tap Stop before handing off' : undefined}>Handoff</button>
              </div>
            )}
            <Thread
              session={session}
              agentLabels={agentLabels}
              onOpenImage={setViewer}
              onAnnotate={annotate}
              onReview={openModel}
              onCancel={() => api(`/api/sessions/${session.id}/cancel`, { method: 'POST' }).catch((e) => flash(e.message))}
            />
            {hasReplyForm && (
              <>
              <AttachChips files={replyFiles} onChange={(files) => updateReply({ files })} disabled={sending} />
              <QueueList queue={session.queue} onRemove={removeQueued} />
              <form className="reply-form" onSubmit={sendReply}>
                <textarea aria-label="Follow-up message" rows={2} maxLength={8000}
                  placeholder={replyGoal ? 'Describe when the work is done…' : 'Write a follow-up…'}
                  readOnly={sending} value={replyText}
                  onChange={(event) => updateReply({ text: event.target.value })}
                  onPaste={pasteFilesHandler(replyFiles, (files) => updateReply({ files }), sending)} />
                <AttachButton files={replyFiles} small={false} label="Attach" onChange={(files) => updateReply({ files })} disabled={sending} />
                {hasOptions(agentModels) && (
                  <details className="reply-options" key={replyKey} onKeyDown={(event) => {
                    if (event.key !== 'Escape' || !event.currentTarget.open) return;
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector('summary').focus();
                  }}>
                    <summary className="btn small" aria-label="Model and effort" title="Model and effort">Model</summary>
                    <div className="reply-option-panel">
                      <AgentOptions models={agentModels} choice={replyChoice} disabled={sending}
                        onChange={(choice) => updateReply({ choice })} />
                    </div>
                  </details>
                )}
                <button type="button" className="btn goal-toggle" aria-pressed={replyGoal} disabled={sending}
                  title="Send as a /goal: the agent keeps working until it is met" onClick={() => updateReply({ goal: !replyGoal })}>
                  Goal
                </button>
                <button type="submit" className="btn primary" disabled={!canReply || sending}>
                  <IconSend /> {replyGoal ? (running ? 'Queue goal' : 'Set goal') : running ? 'Queue' : 'Reply'}
                </button>
              </form>
              </>
            )}
          </section>
        )}
      </main>

      {sendPreview !== undefined && (
        <SendSheet
          preview={view === 'models' ? sendPreview : canvasEmpty ? null : sendPreview}
          reviewAttachment={reviewAttachment}
          agentLabel={agentLabels[session.agent] ?? session.agent}
          projectName={projectsById[session.projectId]?.name ?? session.projectId}
          models={agentModels}
          initialChoice={readChoices()[session.agent]}
          busy={sending}
          onSend={send}
          onClose={() => setSendPreview(undefined)}
        />
      )}
      {handoffTarget && (
        <HandoffSheet key={session.id} agents={config.agents} initialAgent={handoffTarget} session={session}
          busy={sending} running={running} onSubmit={handoff} onClose={() => setHandoffTarget(null)} />
      )}
      {drawerOpen && (
        <SessionDrawer
          sessions={sessions}
          currentId={session.id}
          projectsById={projectsById}
          onPick={(id) => openSession(id, page).catch((e) => flash(e.message))}
          onNew={() => createSession(config).then((s) => openSession(s.id, page)).catch((e) => flash(e.message))}
          onRename={(s) => {
            const title = window.prompt('Name this sketch', s.title);
            if (title) patchSession({ title });
          }}
          onDelete={async (s) => {
            if (!window.confirm(`Delete "${s.title}" and its history?`)) return;
            await api(`/api/sessions/${s.id}`, { method: 'DELETE' });
            const rest = sessions.filter((x) => x.id !== s.id);
            setSessions(rest);
            const replacement = rest[0] ?? await createSession(config);
            await openSession(replacement.id, page, 'replace');
          }}
          onClose={() => setDrawerOpen(false)}
        />
      )}
      {viewer && <ImageViewer url={viewer} onAnnotate={annotate} onClose={() => setViewer(null)} />}
      {approval && (
        <ApprovalModal
          approval={approval}
          agentLabel={agentLabels[approval.agent] ?? approval.agent}
          sessionTitle={approvalSession?.title}
          count={approvals.length}
          onAnswer={answerApproval}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
