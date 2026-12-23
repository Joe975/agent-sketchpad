import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, setUnauthorizedHandler, fileUrl } from './api.js';
import { readDraft, writeDraft } from './drafts.js';
import { useLive } from './live.js';
import Canvas from './Canvas.jsx';
import Thread from './Thread.jsx';
import WorkspaceLeases from './WorkspaceLeases.jsx';
import HardwareUsage from './HardwareUsage.jsx';
import SubscriptionUsage from './SubscriptionUsage.jsx';
import AgentOptions, { hasOptions, readChoices, rememberChoice, resolveChoice } from './AgentOptions.jsx';
import SheetGrip, { readSheetLayout, saveSheetLayout, useSideRoom } from './SheetGrip.jsx';
import { ContextMeter } from './ContextMeter.jsx';
import QueueList from './QueueList.jsx';
import PhotoButton from './PhotoButton.jsx';
import { AttachButton, AttachChips, readAttachments, pasteFilesHandler } from './Attachments.jsx';
import { SendSheet, HandoffSheet, PairScreen, ApprovalModal, SessionDrawer, ImageViewer } from './Dialogs.jsx';
import { IconMenu, IconSend, IconMonitor, IconChat, IconSun, IconMoon } from './icons.jsx';
import { applyTheme, readTheme } from './theme.js';
import { MAIN_PAGE, projectPage, readPage, writePage } from './navigation.js';
import { MainOverview } from './MainChat.jsx';
import { HelperStrip } from './Helpers.jsx';
import { copyText } from './copy-text.js';
import { chatRef } from '../../shared/chat-ref.js';
import { openQuestions } from '../../shared/schedule.js';

const LS_SESSION = 'sketchpad.session';
const LS_DEFAULTS = 'sketchpad.defaults';
const CONNECT_RETRY_MS = 2000;
const Models = lazy(() => import('./Models.jsx'));
const Videos = lazy(() => import('./Videos.jsx'));
const REVIEW_VIEWS = new Set(['models', 'videos']);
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
  const [mainStatus, setMainStatus] = useState(null);
  const chats = useMemo(() => sessions.filter((s) => !s.main), [sessions]);
  const [approvals, setApprovals] = useState([]);
  const [schedules, setSchedules] = useState(null); // stays null on a server without scheduled tasks
  const [canvasEmpty, setCanvasEmpty] = useState(true);
  const [page, setPage] = useState(() => ({ view: 'sketch', threadOpen: false }));
  const { view, threadOpen } = page;
  const [unseen, setUnseen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sendPreview, setSendPreview] = useState(undefined); // undefined = sheet closed
  const [handoffTarget, setHandoffTarget] = useState(null);
  const [sending, setSending] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState({}); // chat id -> { text, files, goal, choice, choiceKey }
  const [connectError, setConnectError] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [deletedId, setDeletedId] = useState(null);
  const leaving = useRef(null);
  const [toast, setToast] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [theme, setTheme] = useState(readTheme);
  const [modelsOpened, setModelsOpened] = useState(false);
  const [videosOpened, setVideosOpened] = useState(false);
  const [reviewAttachment, setReviewAttachment] = useState(null);
  const [sketchModel, setSketchModel] = useState(null);
  const appRef = useRef(null);
  const panelRef = useRef(null);
  const [sheetLayout, setSheetLayout] = useState(readSheetLayout);
  const [dockHint, setDockHint] = useState(null);
  const sideRoom = useSideRoom();
  const dock = sideRoom ? sheetLayout.dock : 'bottom';
  const beside = dock !== 'bottom'; // the chat sits next to the sketch instead of over it
  const changeSheetLayout = (change) => {
    const next = { ...sheetLayout, ...change };
    setSheetLayout(next);
    saveSheetLayout(next);
  };
  const modelRef = useRef(null);
  const videoRef = useRef(null);
  const saveReviews = async () => { await modelRef.current?.save(); await videoRef.current?.save(); };
  const canvasRef = useRef(null);
  const navigation = useRef(0);
  const sessionIdRef = useRef(null);
  sessionIdRef.current = session?.id ?? null;
  const sessionRef = useRef(null);
  sessionRef.current = session;
  const threadOpenRef = useRef(threadOpen);
  threadOpenRef.current = threadOpen;
  const showSession = view === 'sketch' || REVIEW_VIEWS.has(view);
  const showMain = view === 'main';
  const hasReplyForm = Boolean(authed && threadOpen && (showMain || (showSession && session?.turns.length)));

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
    // A failed check says nothing about pairing: the server may be restarting. Keep trying.
    let timer;
    const check = () => api('/api/auth').then((r) => { setConnectError(null); setAuthed(r.authed); }, (error) => {
      setConnectError(error.message);
      timer = setTimeout(check, CONNECT_RETRY_MS);
    });
    check();
    return () => clearTimeout(timer);
  }, []);

  const refreshSessions = useCallback(() => api('/api/sessions').then(setSessions), []);
  const refreshSchedules = useCallback(() => api('/api/schedules').then((list) => setSchedules(Array.isArray(list) ? list : null), () => {}), []);
  useEffect(() => { if (config?.projectControl) refreshSchedules(); }, [config, refreshSchedules]);

  const showPage = useCallback((next, s, mode = 'push') => {
    navigation.current += 1;
    writePage(next, s, mode);
    setPage(next);
    if (next.view === 'models') setModelsOpened(true);
    if (next.view === 'videos') setVideosOpened(true);
    setDrawerOpen(false);
    setSendPreview(undefined);
    setHandoffTarget(null);
    setViewer(null);
  }, []);

  const openMain = useCallback(async (mode) => {
    const pending = ++navigation.current;
    await saveReviews();
    const main = await api('/api/main', { method: 'POST' });
    if (pending !== navigation.current) return;
    sessionIdRef.current = main.session.id;
    setMainStatus(main.status);
    setSession(main.session);
    showPage(MAIN_PAGE, main.session, mode);
  }, [showPage]);

  const openSession = useCallback(async (id, next, mode) => {
    if (sessionRef.current?.id === id && !sessionRef.current.main) {
      showPage(next, sessionRef.current, mode);
      return;
    }
    const pending = ++navigation.current;
    try {
      await saveReviews();
      if (pending !== navigation.current) return;
      const s = await api(`/api/sessions/${encodeURIComponent(id)}`);
      if (pending !== navigation.current) return;
      if (s.main) {
        await openMain(mode);
        return;
      }
      localStorage.setItem(LS_SESSION, s.id);
      sessionIdRef.current = s.id;
      setSession(s);
      setSketchModel(null);
      showPage(next, s, mode);
    } catch (error) {
      if (pending === navigation.current) throw error;
    }
  }, [openMain, showPage]);

  const createSession = useCallback(async (cfg) => {
    const d = readDefaults();
    const projectId = cfg.projects.some((p) => p.id === d.projectId) ? d.projectId : cfg.projects[0].id;
    const agent = cfg.agents.some((a) => a.id === d.agent) ? d.agent : cfg.agents[0]?.id;
    const s = await api('/api/sessions', { method: 'POST', body: { projectId, agent } });
    await refreshSessions();
    return s;
  }, [refreshSessions]);

  const restorePage = useCallback(async (cfg, all) => {
    const list = all.filter((s) => !s.main);
    const last = (sessionRef.current?.main ? null : sessionIdRef.current) ?? localStorage.getItem(LS_SESSION);
    const fallback = list.find((s) => s.id === last) ?? list[0];
    const { sessionId, ...next } = readPage(window.location.search, cfg, fallback?.projectId);
    if (next.view === 'main') {
      await openMain('replace');
      return;
    }
    let destination = next;
    if (sessionId) {
      try {
        await openSession(sessionId, next, 'replace');
        return;
      } catch (error) {
        if (error.status !== 404) throw error;
        flash('That conversation is unavailable.');
        destination = cfg.projectControl ? projectPage(next.projectId) : { view: 'sketch', threadOpen: false };
      }
    }
    const available = fallback?.id === sessionId ? list.find((s) => s.id !== sessionId) : fallback;
    const s = available ?? await createSession(cfg);
    await openSession(s.id, destination, 'replace');
  }, [createSession, flash, openMain, openSession]);

  // Initial load once paired. Until a chat is open there is nothing to use, so a failure retries.
  useEffect(() => {
    if (!authed) return undefined;
    let timer;
    let stopped = false;
    const load = () => (async () => {
      const [cfg, list, pendingApprovals] = await Promise.all([
        api('/api/config'), api('/api/sessions'), api('/api/approvals'),
      ]);
      setConfig(cfg);
      setSessions(list);
      setApprovals(pendingApprovals);
      if (cfg.agents.length) await restorePage(cfg, list);
      setConnectError(null);
    })().catch((err) => {
      if (stopped) return;
      if (sessionRef.current) { flash(err.message); return; }
      setConnectError(err.message);
      timer = setTimeout(load, CONNECT_RETRY_MS);
    });
    load();
    return () => { stopped = true; clearTimeout(timer); };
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
            if (!threadOpenRef.current && !s.main) setUnseen(true);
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
      } else if (msg.type === 'schedules') {
        setSchedules(msg.schedules);
      } else if (msg.type === 'session.deleted') {
        setSessions((list) => list.filter((x) => x.id !== msg.sessionId));
        setDeletedId(msg.sessionId);
      }
    },
    [],
  );

  // After a reconnect, catch up on anything missed.
  const onOpen = useCallback(() => {
    refreshSessions().catch(() => {});
    if (config?.projectControl) refreshSchedules();
    const current = sessionRef.current;
    if (current) {
      api(`/api/sessions/${current.id}`).then((s) => setSession((active) => active === current ? s : active), () => {});
    }
  }, [config, refreshSchedules, refreshSessions]);

  // The open chat was deleted, here or on another device. Move to the newest one left.
  useEffect(() => {
    // Both the delete request and the WebSocket report it; move once.
    if (!deletedId || session?.id !== deletedId || !config || leaving.current === deletedId) return;
    leaving.current = deletedId;
    (async () => {
      const next = chats.find((s) => s.id !== deletedId) ?? await createSession(config);
      await openSession(next.id, page, 'replace');
    })().catch((error) => flash(error.message));
  }, [deletedId, session?.id, config, chats, page, createSession, openSession, flash]);

  const liveStatus = useLive({ enabled: Boolean(authed), onMessage, onOpen });

  const openUnseen = (view === 'sketch' || showMain) && threadOpen && sessions.find((x) => x.id === session?.id)?.unseen;
  useEffect(() => {
    if (openUnseen) api(`/api/sessions/${session.id}/seen`, { method: 'POST' }).catch(() => {});
  }, [openUnseen, session?.id]);

  // A finished turn may have changed the notes or used up today's plan.
  const mainTurn = showMain ? `${session?.turns.at(-1)?.id}:${session?.turns.at(-1)?.status}` : null;
  useEffect(() => {
    if (mainTurn) api('/api/main', { method: 'POST' }).then((main) => setMainStatus(main.status), () => {});
  }, [mainTurn]);

  useEffect(() => {
    if (threadOpen) setUnseen(false);
  }, [threadOpen, session?.turns.length]);

  const agentLabels = useMemo(() => Object.fromEntries((config?.agents ?? []).map((a) => [a.id, a.label])), [config]);
  const projectsById = useMemo(() => Object.fromEntries((config?.projects ?? []).map((p) => [p.id, p])), [config]);

  const patchSession = async (body) => {
    try {
      await saveReviews();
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
      } else if (view === 'videos') {
        const prepared = await videoRef.current?.prepare();
        if (!prepared) throw new Error('Choose a video before sending.');
        setReviewAttachment(prepared.video);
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
        attachments: await readAttachments(files, setUploadProgress),
        ...(!includeModel || !reviewAttachment ? {} : reviewAttachment.kind === 'video' ? {
          reviewVideoId: reviewAttachment.id,
          reviewVideoRevision: reviewAttachment.reviewRevision,
          reviewVideoTime: reviewAttachment.currentTime,
        } : {
          reviewModelId: reviewAttachment.id,
          reviewModelHash: reviewAttachment.modelHash,
          reviewRevision: reviewAttachment.reviewRevision,
        }),
      });
      rememberChoice(session.agent, { model, effort });
      writeDraft(`send:${session.id}`, '');
      if (startedAt === navigation.current) showPage({ ...page, threadOpen: true }, sessionRef.current, 'replace');
    } catch (err) {
      flash(err.message);
    } finally {
      setSending(false);
      setUploadProgress(null);
    }
  };

  const annotate = async (url) => {
    setViewer(null);
    const replace = !canvasRef.current?.isEmpty() ? window.confirm('Replace the canvas with this image? Undo brings your sketch back.') : true;
    if (!replace) return false;
    showPage({ view: 'sketch', threadOpen: threadOpen && beside }, session);
    setSketchModel(null);
    try {
      await canvasRef.current.placeImage(url, { replace: true });
      return true;
    } catch (err) {
      flash(`Could not load image: ${err.message}`);
    }
  };

  const importImage = async ([file]) => {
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
      if (err.status !== 404) return; // the agent is still waiting, so keep the request on screen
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
      showPage({ view: 'models', threadOpen: threadOpen && beside }, saved);
    } catch (err) {
      flash(err.message);
    }
  };

  const openVideo = async ({ id, projectId, fileName }) => {
    const startedAt = navigation.current;
    try {
      if (projectId && projectId !== session.projectId && !await patchSession({ projectId })) return;
      if (fileName) {
        const list = await api(`/api/sessions/${session.id}/videos`);
        id = list.find((v) => v.description?.endsWith(fileName))?.id;
        if (!id) { flash('That video is unavailable. Refresh the Videos list.'); return; }
      }
      const saved = await patchSession({ reviewVideoId: id });
      if (!saved || startedAt !== navigation.current) return;
      showPage({ view: 'videos', threadOpen: threadOpen && beside }, saved);
    } catch (err) {
      flash(err.message);
    }
  };

  const loading = <div className="loading" role="status">{connectError ? <div className="connect-error">
    <p>Can't load Sketchpad from the PC. Trying again…</p><p className="muted">{connectError}</p></div> : 'Loading…'}</div>;
  if (authed === null) return loading;
  if (!authed) return <PairScreen onPaired={() => setAuthed(true)} />;
  if (!config) return loading;
  if (!config.agents.length) return <div className="loading">No agents are enabled in sketchpad.config.json.</div>;
  if (!session) return loading;

  const running = session.running ?? session.turns.at(-1)?.status === 'running';
  const agentModels = config.agents.find((agent) => agent.id === session.agent)?.models ?? [];
  const replyKey = `${session.id}:${session.projectId}:${session.agent}`;
  const replyDraftId = `reply:${session.id}`;
  const reply = replyDrafts[session.id];
  const replyText = reply?.text ?? readDraft(replyDraftId);
  const replyFiles = reply?.files ?? [];
  const replyGoal = Boolean(reply?.goal);
  const canReply = replyGoal ? Boolean(replyText.trim()) : Boolean(replyText.trim() || replyFiles.length);
  const previous = session.turns.findLast((turn) => turn.agent === session.agent && turn.projectId === session.projectId);
  const replyChoice = resolveChoice(agentModels, (reply?.choiceKey === replyKey && reply.choice) || previous);
  const updateReply = (changes) => {
    if (changes.text !== undefined) writeDraft(replyDraftId, changes.text);
    setReplyDrafts((drafts) => ({ ...drafts, [session.id]: { ...drafts[session.id], ...changes } }));
  };
  const sendReply = async (event) => {
    event.preventDefault();
    if (!canReply || sending) return;
    setSending(true);
    try {
      const body = { text: replyText.trim(), ...replyChoice, goal: replyGoal || undefined, attachments: await readAttachments(replyFiles, setUploadProgress) };
      if (running || session.queue?.length) await api(`/api/sessions/${session.id}/queue`, { method: 'POST', body });
      else await submitTurn(body);
      // The box is read-only while sending, so this is what was sent.
      writeDraft(replyDraftId, '');
      setReplyDrafts(({ [session.id]: _sent, ...drafts }) => drafts);
    } catch (err) {
      flash(err.message);
    } finally {
      setSending(false);
      setUploadProgress(null);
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
  const startSuggestion = async (turnId, id) => {
    try {
      await api(`/api/main/suggestions/${turnId}/${id}/start`, { method: 'POST' });
    } catch (err) {
      flash(err.message);
    }
  };
  const mainUnread = !showMain && sessions.some((s) => s.main && s.unseen);
  const approvalSession = approval && sessions.find((s) => s.id === approval.sessionId);
  const showProjects = view === 'projects';
  const questions = (schedules ?? []).reduce((sum, schedule) => sum + openQuestions(schedule), 0);
  const planned = session.schedule?.role === 'plan' ? schedules?.find((s) => s.id === session.schedule.id && s.plan.sessionId === session.id) : null;
  const openRun = async (id) => {
    try {
      await openSession(id, { view: 'sketch', threadOpen: true });
    } catch (error) {
      flash(error.message);
    }
  };
  const changeView = (next) => {
    if (next === view) return;
    if (next === 'main') {
      openMain().catch((err) => flash(err.message));
      return;
    }
    if (next === 'projects') {
      showPage(projectPage(session.main ? null : session.projectId), session);
      return;
    }
    if (session.main) {
      // Back to the sketch they were in before the main chat.
      const last = chats.find((s) => s.id === localStorage.getItem(LS_SESSION)) ?? chats[0];
      (last ? Promise.resolve(last) : createSession(config))
        .then((s) => openSession(s.id, { view: next, threadOpen: next === 'sketch' && Boolean(s.turnCount) }))
        .catch((err) => flash(err.message));
      return;
    }
    const keepReplies = showSession ? threadOpen : session.turns.length > 0;
    showPage({ view: next, threadOpen: keepReplies && (beside || !REVIEW_VIEWS.has(next)) }, session);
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
          {config.mainChat && <button className={`btn small${mainUnread ? ' badge' : ''}`} aria-pressed={showMain} onClick={() => changeView('main')} title={mainUnread ? 'Main chat has a new reply' : 'Main chat'}>Main</button>}
          {config.projectControl && <button className="btn small" aria-pressed={showProjects} onClick={() => changeView('projects')}
            title={questions ? `${questions} open ${questions === 1 ? 'question' : 'questions'} about scheduled tasks` : undefined}>Projects{questions > 0 && <span className="view-count" aria-hidden="true">{questions}</span>}</button>}
          <button className="btn small" aria-pressed={view === 'sketch'} onClick={() => changeView('sketch')}>Sketch</button>
          <button className="btn small" aria-pressed={view === 'models'} onClick={() => changeView('models')}>Models</button>
          <button className="btn small" aria-pressed={view === 'videos'} onClick={() => changeView('videos')}>Videos</button>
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
        <PhotoButton className="icon-btn" label="Add a photo to the sketch" onPick={importImage} />
        <button className="icon-btn desktop-shot" onClick={desktopShot} aria-label="Screenshot the PC" title="Screenshot the PC">
          <IconMonitor />
        </button>
        <button className={`icon-btn ${unseen ? 'badge' : ''}`} onClick={() => showPage({ ...page, threadOpen: !threadOpen }, session)} aria-label="Replies" aria-pressed={threadOpen} title="Replies">
          <IconChat />
        </button>
        <button className="btn primary send-btn" onClick={openSend} disabled={running || sending}>
          <IconSend /> {running ? 'Working…' : 'Send'}
        </button>
        </>}
      </header>

      <main className="workspace">
        {showProjects && (
          <Suspense fallback={<div className="loading">Loading projects…</div>}>
            <Projects projects={config.projects} agents={config.agents} agentLabels={agentLabels}
              sessions={chats} schedules={schedules} selected={page.projectId} onSelect={(id) => showPage(projectPage(id), session)} onOpenRun={openRun}
              onStarted={() => refreshSessions().catch((error) => flash(error.message))} />
          </Suspense>
        )}
        {!session.main && <div className="sketch-space" hidden={view !== 'sketch'}><Canvas key={session.id} ref={canvasRef} theme={theme} sessionId={session.id} onEmptyChange={setCanvasEmpty} /></div>}
        {modelsOpened && !session.main && <div className="model-space" hidden={view !== 'models'}>
          <Suspense fallback={<div className="loading">Loading model tools…</div>}>
            <Models key={`${session.id}:${session.projectId}`} ref={modelRef} theme={theme} session={session} active={view === 'models'}
              examples={config.modelExamples ?? []} onSelect={(id) => openModel({ id })} onExample={openModel}
              onSketch={async (image, model) => {
                if (await annotate(image)) setSketchModel(model);
              }} />
          </Suspense>
        </div>}
        {videosOpened && !session.main && <div className="model-space" hidden={view !== 'videos'}>
          <Suspense fallback={<div className="loading">Loading video tools…</div>}>
            <Videos key={`${session.id}:${session.projectId}`} ref={videoRef} session={session} active={view === 'videos'}
              onSelect={(id) => openVideo({ id })}
              onSketch={async (image, video) => {
                if (await annotate(image)) setSketchModel(video);
              }} />
          </Suspense>
        </div>}
        {dockHint && <div className={`dock-hint dock-hint-${dockHint}`} aria-hidden="true" />}
        {threadOpen && (showSession || showMain) && (
          <section className={showMain ? 'panel panel-full' : `panel dock-${dock}`} ref={panelRef} style={{
            '--sheet-h': sheetLayout.height ? `${sheetLayout.height}px` : undefined,
            '--sheet-w': sheetLayout.width ? `${sheetLayout.width}px` : undefined,
          }}>
            {showMain ? <MainOverview chats={chats} status={mainStatus} running={running} projectsById={projectsById} onOpenChat={openRun} onError={flash} />
              : <SheetGrip panelRef={panelRef} layout={sheetLayout} dock={dock} onChange={changeSheetLayout} onDockHint={setDockHint} />}
            {!showMain && session.turns.length > 0 && (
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
            {!showMain && <HelperStrip key={session.id} session={session} sessions={chats} approvals={approvals} agentLabels={agentLabels} onOpenChat={openRun} onError={flash} />}
            <Thread
              session={session}
              agentLabels={agentLabels}
              onOpenImage={setViewer}
              onAnnotate={annotate}
              onReview={openModel}
              onReviewVideo={openVideo}
              schedule={planned}
              onOpenChat={openRun}
              onStart={startSuggestion}
              onCancel={() => api(`/api/sessions/${session.id}/cancel`, { method: 'POST' }).catch((e) => flash(e.message))}
            />
            {hasReplyForm && (
              <>
              <AttachChips files={replyFiles} onChange={(files) => updateReply({ files })} disabled={sending} progress={uploadProgress} />
              <QueueList queue={session.queue} onRemove={removeQueued} />
              <form className="reply-form" onSubmit={sendReply}>
                <textarea aria-label="Follow-up message" rows={2} maxLength={8000}
                  placeholder={replyGoal ? 'Describe when the work is done…' : showMain ? 'Ask about your chats, or say what to start…' : 'Write a follow-up…'}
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
                        onChange={(choice) => updateReply({ choice, choiceKey: replyKey })} />
                    </div>
                  </details>
                )}
                {!showMain && <button type="button" className="btn goal-toggle" aria-pressed={replyGoal} disabled={sending}
                  title="Send as a /goal: the agent keeps working until it is met" onClick={() => updateReply({ goal: !replyGoal })}>
                  Goal
                </button>}
                <button type="submit" className="btn primary" disabled={!canReply || sending}>
                  <IconSend /> {replyGoal ? (running ? 'Queue goal' : 'Set goal') : running ? 'Queue' : showMain ? 'Send' : 'Reply'}
                </button>
              </form>
              </>
            )}
          </section>
        )}
      </main>

      {sendPreview !== undefined && (
        <SendSheet
          draftId={`send:${session.id}`}
          preview={REVIEW_VIEWS.has(view) ? sendPreview : canvasEmpty ? null : sendPreview}
          reviewAttachment={reviewAttachment}
          agentLabel={agentLabels[session.agent] ?? session.agent}
          projectName={projectsById[session.projectId]?.name ?? session.projectId}
          models={agentModels}
          initialChoice={readChoices()[session.agent]}
          busy={sending}
          uploadProgress={uploadProgress}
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
          sessions={chats}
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
            try {
              await api(`/api/sessions/${s.id}`, { method: 'DELETE' });
              setSessions((list) => list.filter((x) => x.id !== s.id));
              setDeletedId(s.id);
            } catch (error) {
              flash(error.message);
            }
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
