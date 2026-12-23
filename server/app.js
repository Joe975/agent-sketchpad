import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { WebSocketServer } from 'ws';
import { Store, sessionSummary } from './store.js';
import { Auth, isLocalBrowser } from './auth.js';
import { Approvals } from './approvals.js';
import { Runs, HttpError } from './runs.js';
import { Repeats } from './repeats.js';
import { Schedules } from './schedules.js';
import { MainChat } from './main-chat.js';
import { HelperChats } from './helper-chats.js';
import { createAdapters } from './agents/index.js';
import { listProjects, findProject } from './projects.js';
import { captureDesktop } from './screenshot.js';
import { checkChoice } from './agents/models.js';
import { ROOT } from './config.js';
import { Models } from './models.js';
import { Videos } from './videos.js';
import { Uploads } from './uploads.js';
import { createTabletTls } from './tablet-tls.js';
import { projectView } from './project-view.js';
import { openLeases } from './leases.js';
import { createHardwareStatus } from './hardware-status.js';
import { createSubscriptionUsage } from './subscription-usage.js';

/** Headers for every response. connect-src names the live-update socket explicitly for older browsers. */
export function securityHeaders(socketOrigin) {
  return {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob: ${socketOrigin}; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
}

/** A WebSocket upgrade from a browser must come from a page served by this server (same host and port). */
export function sameOriginSocket(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // not a browser; the device token still applies
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const INLINE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.txt', '.md', '.log', '.json', '.csv']);
// Paths come from our own lookups. Express would otherwise 404 anything under a dot-folder, such as a .worktrees checkout.
const SEND_FILE = { dotfiles: 'allow' };
const MAX_UPLOADS = 8;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // inside the JSON message; larger files stream to /api/uploads
const REQUEST_TIMEOUT_MS = 60 * 60 * 1000; // Node's 5 minutes would cut off a long video on slow Wi-Fi

/** Files from the tablet: [{ name, data: 'data:...;base64,...' }], or [{ name, upload: id }] for one streamed to /api/uploads. */
export function decodeAttachments(list, uploads) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > MAX_UPLOADS) throw new HttpError(400, `Attach up to ${MAX_UPLOADS} files`);
  const streamed = list.filter((item) => item?.upload !== undefined).map((item) => item.upload);
  if (new Set(streamed).size !== streamed.length) throw new HttpError(400, 'Each uploaded file can be attached once');
  return list.map((item) => {
    const name = String(item?.name ?? 'file').slice(0, 120);
    if (item?.upload !== undefined) return { name, source: uploads.resolve(item.upload) };
    const m = /^data:[^,]*?;base64,(.*)$/s.exec(String(item?.data ?? ''));
    if (!m) throw new HttpError(400, 'Attachments must be base64 data URLs');
    const buffer = Buffer.from(m[1], 'base64');
    if (buffer.length > MAX_UPLOAD_BYTES) throw new HttpError(413, 'Each file must be under 25 MB');
    return { name, buffer };
  });
}

export function decodePngDataUrl(dataUrl) {
  if (!dataUrl) return null;
  const m = /^data:image\/png;base64,(.+)$/s.exec(dataUrl);
  if (!m) throw new HttpError(400, 'image must be a PNG data URL');
  const buf = Buffer.from(m[1], 'base64');
  if (!buf.subarray(0, 4).equals(PNG_MAGIC)) throw new HttpError(400, 'image is not a PNG');
  return buf;
}

function isLoopback(req) {
  const a = req.socket.remoteAddress ?? '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

/**
 * Build the HTTP + WebSocket server. Nothing listens until you call server.listen().
 * Options: config, adapters (override for tests), screenshot (override for tests).
 */
export function createServer({
  config, adapters, screenshot = captureDesktop, webDist = path.join(ROOT, 'web', 'dist'),
  localBrowser = isLocalBrowser, hardwareStatus = createHardwareStatus({ monitorUrl: config.hardwareMonitorUrl }),
  subscriptionUsage = config.subscriptionUsage?.snapshot ? createSubscriptionUsage(config.subscriptionUsage) : null,
}) {
  const tablet = config.tabletTls == null ? null : createTabletTls(config.tabletTls);
  const ledger = tablet && config.leases ? openLeases(config) : null;
  const store = new Store(config.dataDir);
  const models = new Models(config, store);
  const videos = new Videos(config, store);
  const uploads = new Uploads(config.dataDir);
  const auth = tablet ? null : new Auth(config.dataDir);
  // Saved rules are listed and removed on a project's page, which only certificate mode has.
  const approvals = new Approvals({ timeoutMs: config.approvalTimeoutSec * 1000, rulesFile: path.join(config.dataDir, 'approval-rules.json'),
    canSaveRules: (projectId) => Boolean(tablet) && projectId !== 'scratch' });
  const server = tablet?.server ?? http.createServer();
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  const approvalServer = tablet ? http.createServer() : server;
  const internalUrl = (name) => `http://127.0.0.1:${approvalServer.address().port}/internal/${name}`;
  const runs = new Runs({
    store,
    models,
    videos,
    config,
    adapters: adapters ?? createAdapters(config.agents),
    approvals,
    approvalUrl: () => internalUrl('approval'),
    mcpScript: path.join(ROOT, 'server', 'approval-mcp.js'),
    chatsUrl: () => internalUrl('chats'),
    chatsScript: path.join(ROOT, 'server', 'main-chat-mcp.js'),
    helpersUrl: () => internalUrl('helpers'),
    helpersScript: path.join(ROOT, 'server', 'helper-mcp.js'),
  });

  /** Create a chat in a project and start its agent. Returns the new session id. */
  function startChat({ projectId, agent, text, model = '', effort = '', imageBuffer = null, attachments = [], title, repeat = null, schedule = null, readOnly = false, viaMain = false, viaLead = false, leadId = null, worktree = null }) {
    title ??= (text.split(/\r?\n/, 1)[0] || attachments[0].name).slice(0, 120);
    const session = store.createSession({ title, projectId, agent });
    if (leadId) {
      session.lead = { id: leadId, reported: null };
      if (worktree) session.worktree = worktree;
      store.saveSession(session);
    }
    try {
      runs.submit(session.id, { text, imageBuffer, attachments, model, effort, repeat, schedule, readOnly, viaMain, viaLead });
    } catch (err) {
      store.deleteSession(session.id);
      throw err;
    }
    return session.id;
  }
  const repeats = new Repeats({ runs, file: path.join(config.dataDir, 'repeats.json'), startChat });
  const schedules = new Schedules({ runs, file: path.join(config.dataDir, 'schedules.json'), startChat });
  runs.planningNote = (session) => schedules.followUpNote(session);
  const helpers = new HelperChats({ runs, approvals, config, uploads, startChat, validateChoice, gatherMs: config.helperGatherMs });
  const mainChat = new MainChat({ runs, approvals, config, file: path.join(config.dataDir, 'main-chat.json'), uploads, helpers, startChat, validateChoice });

  // Warm the model catalogs (Codex asks its CLI, which takes a second or two).
  for (const a of Object.values(runs.adapters)) a.adapter.catalog?.().catch(() => {});

  const app = express();
  app.disable('x-powered-by');
  // The same headers in both modes: agent output must not make the tablet load remote content.
  app.use((req, res, next) => {
    if (tablet && !tablet.allows(req, !['GET', 'HEAD'].includes(req.method))) {
      return res.status(403).json({ error: 'Tablet certificate or request origin rejected' });
    }
    const socketOrigin = tablet ? config.tabletTls.origin.replace(/^https:/, 'wss:') : `ws://${req.headers.host ?? 'localhost'}`;
    res.set(securityHeaders(socketOrigin));
    next();
  });
  app.use(express.json({ limit: '120mb' }));

  // Legacy pairing routes are available only in HTTP mode.
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/auth', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (tablet) return res.json({ authed: true });
    const local = localBrowser(req);
    if (local) res.setHeader('Set-Cookie', auth.cookieHeader());
    res.json({ authed: local || auth.checkRequest(req) });
  });
  if (!tablet) {
    app.post('/api/pair', (req, res) => {
      const token = auth.tryPin(req.body?.pin ?? '');
      if (!token) return res.status(401).json({ error: 'Wrong or expired PIN' });
      res.setHeader('Set-Cookie', auth.cookieHeader());
      res.json({ ok: true });
    });
    app.get('/pair', (req, res) => {
      if (!auth.checkToken(String(req.query.token ?? ''))) return res.status(401).send('Bad pairing link');
      res.setHeader('Set-Cookie', auth.cookieHeader());
      res.redirect('/');
    });
  }

  // Called by the approval MCP server a Claude run spawned. Held open until the tablet answers.
  const internal = tablet ? express() : app;
  if (tablet) {
    internal.disable('x-powered-by');
    internal.use(express.json({ limit: '40mb' }));
    approvalServer.on('request', internal);
  }
  // Called by the MCP servers of the main chat and of chats that can start helpers, for each of their tools.
  for (const [name, chats] of [['chats', mainChat], ['helpers', helpers]]) {
    internal.post(`/internal/${name}`, async (req, res) => {
      if (!isLoopback(req)) return res.status(403).json({ error: 'loopback only' });
      const { secret, tool, args } = req.body ?? {};
      try {
        res.json({ text: await chats.call(approvals.runFor(secret), tool, args) });
      } catch (err) {
        if (!err.status) console.error(`Tool ${tool} (${name}) failed:`, err);
        res.status(err.status ?? 500).json({ error: err.message });
      }
    });
  }
  internal.post('/internal/approval', async (req, res, next) => {
    try {
      if (!isLoopback(req)) return res.status(403).json({ error: 'loopback only' });
      const { secret, tool_name: toolName, input = {} } = req.body ?? {};
      const result = await approvals.request({ secret, toolName, input });
      res.json(result.allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: result.message });
    } catch (err) {
      next(err);
    }
  });

  if (!tablet) {
    app.use('/api', (req, res, next) => (auth.checkRequest(req) ? next() : res.status(401).json({ error: 'Not paired' })));
  }

  const sessionParam = (req) => {
    const s = runs.load(req.params.id);
    if (!s) throw new HttpError(404, 'No such session');
    return s;
  };

  async function validateChoice(agent, model, effort) {
    if (![model, effort].every((value) => value == null || typeof value === 'string')) {
      throw new HttpError(400, 'Model and effort must be strings');
    }
    const entry = runs.adapters[agent];
    if (entry && (model || effort)) {
      const problem = checkChoice((await entry.adapter.catalog?.()) ?? [], model, effort);
      if (problem) throw new HttpError(400, problem);
    }
  }

  app.get('/api/config', async (_req, res) => {
    const agents = await Promise.all(
      Object.entries(runs.adapters).map(async ([id, a]) => ({ id, label: a.label, models: (await a.adapter.catalog?.()) ?? [] })),
    );
    res.json({
      agents,
      projectControl: Boolean(tablet),
      userName: config.userName,
      machineName: config.machineName,
      leases: Boolean(ledger),
      subscriptionUsage: Boolean(tablet && subscriptionUsage),
      subscriptionUsageRefresh: Boolean(tablet && subscriptionUsage?.canRefresh),
      mainChat: mainChat.enabled,
      projects: listProjects(config).map(({ id, name }) => ({ id, name })),
      modelExamples: models.examples().map(({ id, title, projectId, description }) => ({ id, title, projectId, description })),
    });
  });

  app.get('/api/hardware', async (_req, res) => res.json(await hardwareStatus()));

  if (tablet) {
    if (ledger) {
      app.get('/api/leases', (_req, res) => res.json(ledger.status()));
      app.post('/api/pc-claim/:action', (req, res) => {
        try {
          res.json(ledger.control(req.params.action, req.body));
        } catch (error) {
          throw new HttpError(409, error.message);
        }
      });
    }
    if (subscriptionUsage) {
      app.get('/api/subscription-usage', async (_req, res) => res.json(await subscriptionUsage()));
      app.post('/api/subscription-usage/refresh', async (_req, res) => {
        if (!subscriptionUsage.canRefresh) throw new HttpError(404, 'No usage refresh command configured');
        try {
          res.json(await subscriptionUsage({ refresh: true }));
        } catch (error) {
          throw new HttpError(502, error.message);
        }
      });
    }

    const projectParam = (req) => {
      const project = findProject(config, req.params.id);
      if (!project || project.id === 'scratch') throw new HttpError(404, 'No such project');
      return project;
    };
    app.get('/api/projects/:id', async (req, res) => res.json(await projectView(projectParam(req))));
    app.post('/api/projects/:id/updates', async (req, res) => {
      const project = projectParam(req);
      const { agent, text, model = '', effort = '', attachments } = req.body ?? {};
      if (typeof agent !== 'string' || !Object.hasOwn(runs.adapters, agent)) throw new HttpError(400, 'Unknown agent');
      const instruction = typeof text === 'string' ? text.trim() : '';
      const files = decodeAttachments(attachments, uploads);
      if ((!instruction && !files.length) || instruction.length > 8000) {
        throw new HttpError(400, 'Enter an instruction up to 8,000 characters, attach a file, or both');
      }
      await validateChoice(agent, model, effort);
      const sessionId = startChat({ projectId: project.id, agent, text: instruction, attachments: files, model, effort });
      res.status(201).json({ sessionId });
    });
    app.get('/api/projects/:id/repeats', (req, res) => res.json(repeats.list(projectParam(req).id)));
    app.post('/api/projects/:id/repeats', async (req, res) => {
      const project = projectParam(req);
      const { agent, text, model = '', effort = '', everyMinutes, until } = req.body ?? {};
      if (typeof agent !== 'string' || !Object.hasOwn(runs.adapters, agent)) throw new HttpError(400, 'Unknown agent');
      const instruction = typeof text === 'string' ? text.trim() : '';
      if (!instruction || instruction.length > 8000) throw new HttpError(400, 'Enter an instruction up to 8,000 characters');
      await validateChoice(agent, model, effort);
      const repeat = repeats.create({ projectId: project.id, agent, text: instruction, model, effort, everyMinutes, until });
      res.status(201).json({ repeat, sessionId: repeat.sessionIds[0] });
    });
    app.post('/api/repeats/:id/stop', (req, res) => {
      const repeat = repeats.stop(req.params.id);
      if (!repeat) throw new HttpError(404, 'No such repeat');
      res.json(repeat);
    });

    const knownAgent = (agent) => {
      if (typeof agent !== 'string' || !Object.hasOwn(runs.adapters, agent)) throw new HttpError(400, 'Unknown agent');
    };
    app.get('/api/schedules', (_req, res) => res.json(schedules.list()));
    app.post('/api/projects/:id/schedules', async (req, res) => {
      const project = projectParam(req);
      const { agent, text, model = '', effort = '', when } = req.body ?? {};
      knownAgent(agent);
      await validateChoice(agent, model, effort);
      res.status(201).json(schedules.create({ projectId: project.id, agent, text, model, effort, when }));
    });
    app.patch('/api/schedules/:id', async (req, res) => {
      const { agent, model, effort } = { ...schedules.get(req.params.id), ...req.body };
      knownAgent(agent);
      await validateChoice(agent, model, effort);
      res.json(schedules.update(req.params.id, req.body ?? {}));
    });
    app.patch('/api/schedules/:id/plan', (req, res) => res.json(schedules.updatePlan(req.params.id, req.body ?? {})));
    app.post('/api/schedules/:id/replan', (req, res) => res.json(schedules.replan(req.params.id)));
    app.post('/api/schedules/:id/run', (req, res) => res.json(schedules.runNow(req.params.id)));
    app.delete('/api/schedules/:id', (req, res) => {
      schedules.remove(req.params.id);
      res.status(204).end();
    });
  }

  // POST because the first one creates the chat.
  app.post('/api/main', (_req, res) => {
    const session = mainChat.open();
    res.json({ session: { ...session, running: runs.isRunning(session.id) }, status: mainChat.status() });
  });
  app.post('/api/main/plan', (_req, res) => {
    mainChat.plan();
    res.status(201).json(mainChat.status());
  });
  app.post('/api/main/suggestions/:turnId/:id/start', async (req, res) => {
    res.status(201).json({ sessionId: await mainChat.startSuggestion(req.params.turnId, req.params.id) });
  });

  // Raw body, sent as application/octet-stream so the JSON parser leaves it alone.
  app.post('/api/uploads', async (req, res) => res.status(201).json(await uploads.receive(req)));

  app.get('/api/sessions', (_req, res) => {
    res.json(store.listSessions().map((s) => ({ ...s, running: runs.isRunning(s.id) })));
  });

  app.post('/api/sessions', (req, res) => {
    const { title, projectId = 'scratch', agent = Object.keys(runs.adapters)[0] } = req.body ?? {};
    if (!findProject(config, projectId)) throw new HttpError(400, 'Unknown project');
    if (!runs.adapters[agent]) throw new HttpError(400, 'Unknown agent');
    res.status(201).json(store.createSession({ title, projectId, agent }));
  });

  app.get('/api/sessions/:id', (req, res) => res.json({ ...sessionParam(req), running: runs.isRunning(req.params.id) }));

  app.patch('/api/sessions/:id', (req, res) => {
    const s = sessionParam(req);
    const { title, projectId, agent, reviewModelId, reviewVideoId, flagged } = req.body ?? {};
    if (s.main && (projectId !== undefined || agent !== undefined)) throw new HttpError(409, 'The main chat keeps its project and agent');
    if ((projectId || agent) && runs.isRunning(s.id)) throw new HttpError(409, 'Wait for the agent to finish first');
    if (projectId !== undefined) {
      if (!findProject(config, projectId)) throw new HttpError(400, 'Unknown project');
      s.projectId = projectId;
      delete s.reviewModelId;
      delete s.reviewVideoId;
    }
    if (agent !== undefined) {
      if (!runs.adapters[agent]) throw new HttpError(400, 'Unknown agent');
      s.agent = agent;
    }
    if (typeof title === 'string' && title.trim()) s.title = title.trim().slice(0, 120);
    if (reviewModelId !== undefined) {
      if (reviewModelId !== null) models.resolve(s, reviewModelId);
      s.reviewModelId = reviewModelId;
    }
    if (reviewVideoId !== undefined) {
      if (reviewVideoId !== null) videos.resolve(s, reviewVideoId);
      s.reviewVideoId = reviewVideoId;
    }
    if (flagged !== undefined && typeof flagged !== 'boolean') throw new HttpError(400, 'flagged must be true or false');
    if (flagged === true) s.flagged = true;
    if (flagged === false) delete s.flagged;
    // Flagging alone should not move the chat to the top of recent activity.
    const onlyFlag = Object.keys(req.body ?? {}).every((key) => key === 'flagged');
    runs.save(s, { touch: !onlyFlag });
    res.json(s);
  });

  app.post('/api/sessions/:id/seen', (req, res) => {
    const s = sessionParam(req);
    s.seenAt = Date.now();
    runs.save(s, { touch: false });
    res.json(sessionSummary(s));
  });

  app.delete('/api/sessions/:id', (req, res) => {
    if (sessionParam(req).main) throw new HttpError(409, 'The main chat cannot be deleted');
    runs.delete(req.params.id);
    helpers.forgetChat(req.params.id);
    schedules.forgetChat(req.params.id);
    broadcast({ type: 'session.deleted', sessionId: req.params.id });
    res.status(204).end();
  });

  app.get('/api/sessions/:id/scene', (req, res) => {
    sessionParam(req);
    res.json(store.getScene(req.params.id) ?? { elements: [], appState: {}, files: {} });
  });

  app.put('/api/sessions/:id/scene', (req, res) => {
    sessionParam(req);
    res.json(store.saveScene(req.params.id, req.body ?? {}));
  });

  app.get('/api/sessions/:id/models', (req, res) => res.json(models.publicList(sessionParam(req))));
  app.get('/api/sessions/:id/models/:modelId', (req, res) => {
    const session = sessionParam(req);
    res.json(models.describe(session, models.resolve(session, req.params.modelId)));
  });
  app.get('/api/sessions/:id/models/:modelId/parts/:partId', (req, res) => {
    const model = models.resolve(sessionParam(req), req.params.modelId);
    const part = model.parts.find((p) => p.id === req.params.partId);
    if (!part) throw new HttpError(404, 'No such part');
    if (!tablet) res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(part.file, SEND_FILE);
  });
  app.put('/api/sessions/:id/models/:modelId/review', (req, res) => {
    const session = sessionParam(req);
    const model = models.resolve(session, req.params.modelId);
    res.json(models.saveReview(session, model, req.body ?? {}));
  });

  app.get('/api/sessions/:id/videos', (req, res) => res.json(videos.publicList(sessionParam(req))));
  // Raw body, streamed to disk: a clip from the tablet can be far larger than the JSON limit.
  app.post('/api/sessions/:id/videos', async (req, res) => {
    res.status(201).json(await videos.upload(sessionParam(req), req, req.query.name));
  });
  app.get('/api/sessions/:id/videos/:videoId', (req, res) => {
    const session = sessionParam(req);
    res.json(videos.describe(session, videos.resolve(session, req.params.videoId)));
  });
  // sendFile answers Range requests, which the player needs to seek.
  app.get('/api/sessions/:id/videos/:videoId/file', (req, res) => {
    const video = videos.resolve(sessionParam(req), req.params.videoId);
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(video.source);
  });
  app.put('/api/sessions/:id/videos/:videoId/review', (req, res) => {
    const session = sessionParam(req);
    res.json(videos.saveReview(session, videos.resolve(session, req.params.videoId), req.body ?? {}));
  });
  app.put('/api/sessions/:id/videos/:videoId/stills/:noteId', (req, res) => {
    const session = sessionParam(req);
    res.json(videos.saveStill(session, videos.resolve(session, req.params.videoId), req.params.noteId, req.body?.image));
  });
  app.get('/api/sessions/:id/videos/:videoId/stills/:noteId', (req, res) => {
    const session = sessionParam(req);
    const file = videos.stillPath(session, videos.resolve(session, req.params.videoId), req.params.noteId);
    if (!fs.existsSync(file)) throw new HttpError(404, 'No still for this note');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(file);
  });

  app.post('/api/sessions/:id/turns', async (req, res) => {
    const { agent } = sessionParam(req);
    const { text = '', image, model = '', effort = '', reviewModelId, reviewModelHash, reviewRevision, reviewVideoId, reviewVideoRevision, reviewVideoTime, attachments, goal } = req.body ?? {};
    await validateChoice(agent, model, effort);
    if (sessionParam(req).agent !== agent) throw new HttpError(409, 'The agent changed. Check your model and effort and try again.');
    const { userTurn, turn } = runs.submit(req.params.id, { text: String(text), imageBuffer: decodePngDataUrl(image), attachments: decodeAttachments(attachments, uploads), model, effort, reviewModelId, reviewModelHash, reviewRevision, reviewVideoId, reviewVideoRevision, reviewVideoTime, goal: goal === true });
    res.status(201).json({ userTurn, turn });
  });

  app.post('/api/sessions/:id/queue', async (req, res) => {
    const { agent } = sessionParam(req);
    const { text = '', model = '', effort = '', attachments, goal } = req.body ?? {};
    await validateChoice(agent, model, effort);
    if (sessionParam(req).agent !== agent) throw new HttpError(409, 'The agent changed. Check your model and effort and try again.');
    res.status(201).json(runs.enqueue(req.params.id, { text: String(text), attachments: decodeAttachments(attachments, uploads), model, effort, goal: goal === true }));
  });

  app.post('/api/sessions/:id/handoff', async (req, res) => {
    const session = sessionParam(req);
    const { agent, model = '', effort = '', text = '', fromTurnId, fresh = false } = req.body ?? {};
    if (typeof agent !== 'string' || !Object.hasOwn(runs.adapters, agent)) throw new HttpError(400, 'Unknown agent');
    if (typeof text !== 'string' || text.length > 8000) throw new HttpError(400, 'Enter a prompt up to 8,000 characters');
    if (runs.isRunning(session.id)) throw new HttpError(409, 'Wait for the current reply or tap Stop before handing off');
    const lastTurnId = session.turns.at(-1)?.id;
    if (!lastTurnId) throw new HttpError(409, 'Start the chat before handing it off');
    if (fromTurnId !== lastTurnId) throw new HttpError(409, 'The chat changed. Review the latest reply and try again.');
    await validateChoice(agent, model, effort);
    const current = sessionParam(req);
    if (current.agent !== session.agent || current.projectId !== session.projectId || current.turns.at(-1)?.id !== lastTurnId) {
      throw new HttpError(409, 'The chat changed. Review the latest reply and try again.');
    }
    const { userTurn, turn } = runs.submit(session.id, { text: text.trim(), model, effort, handoffAgent: agent, fresh: fresh === true });
    res.status(201).json({ userTurn, turn });
  });

  app.delete('/api/sessions/:id/queue/:queueId', (req, res) => {
    sessionParam(req);
    if (!runs.dequeue(req.params.id, req.params.queueId)) throw new HttpError(404, 'That message is no longer queued');
    res.status(204).end();
  });

  app.post('/api/sessions/:id/continuation', (req, res) => {
    const { turnId, runAt } = req.body ?? {};
    res.status(201).json(runs.scheduleContinuation(req.params.id, { turnId, runAt }));
  });

  app.delete('/api/sessions/:id/continuation/:continuationId', (req, res) => {
    if (!runs.cancelContinuation(req.params.id, req.params.continuationId)) {
      throw new HttpError(404, 'That continuation is no longer scheduled');
    }
    res.status(204).end();
  });

  app.delete('/api/sessions/:id/check-in/:checkInId', (req, res) => {
    if (!runs.cancelCheckIn(req.params.id, req.params.checkInId)) {
      throw new HttpError(404, 'That check-in is no longer booked');
    }
    res.status(204).end();
  });

  app.post('/api/sessions/:id/check-in/:checkInId/send', (req, res) => {
    runs.sendCheckInNow(req.params.id, req.params.checkInId);
    res.status(201).end();
  });

  app.post('/api/sessions/:id/cancel', (req, res) => {
    sessionParam(req);
    res.json({ cancelled: runs.cancel(req.params.id) });
  });

  app.get('/api/sessions/:id/files/:name', (req, res) => {
    sessionParam(req);
    const p = store.filePath(req.params.id, req.params.name);
    if (!p || !fs.existsSync(p)) return res.status(404).end();
    if (!tablet) res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    // Uploads are untrusted: show known-safe types inline, download the rest.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!INLINE_EXT.has(path.extname(p).toLowerCase())) res.setHeader('Content-Disposition', 'attachment');
    res.sendFile(p, SEND_FILE);
  });

  app.post('/api/sessions/:id/screenshot', async (req, res, next) => {
    try {
      sessionParam(req);
      const name = store.saveImage(req.params.id, Buffer.alloc(0), '.png', 'desktop');
      await screenshot(store.filePath(req.params.id, name));
      res.status(201).json({ file: name });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/approvals', (_req, res) => res.json(approvals.pending()));
  app.post('/api/approvals/:id', (req, res) => {
    const ok = approvals.resolve(req.params.id, Boolean(req.body?.allow), req.body?.message,
      { always: req.body?.always === true });
    if (!ok) throw new HttpError(404, 'That request is gone (answered or timed out)');
    res.json({ ok: true });
  });
  app.get('/api/approval-rules', (req, res) => {
    const { projectId } = req.query;
    res.json(approvals.listRules().filter((rule) => !projectId || rule.kind === 'app' || rule.projectId === projectId));
  });
  app.delete('/api/approval-rules/:id', (req, res) => {
    if (!approvals.removeRule(req.params.id)) throw new HttpError(404, 'That rule is already gone');
    res.json({ ok: true });
  });

  // ---- web app ----
  if (fs.existsSync(webDist)) {
    // Built files carry a content hash in their name, so a browser can keep them: about 4 MB the tablet
    // would otherwise fetch and compile on every open. A missing one is a 404, not the app page.
    app.use('/assets', express.static(path.join(webDist, 'assets'), {
      index: false, fallthrough: false, setHeaders: (res) => res.setHeader('Cache-Control', 'private, max-age=31536000, immutable'),
    }));
    app.use(express.static(webDist, { index: false }));
    app.get(/^(?!\/api\/|\/internal\/|\/ws$).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html'), SEND_FILE));
  }

  app.use((err, _req, res, _next) => {
    const status = err.status ?? err.statusCode ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: err.message });
  });

  server.on('request', app);

  // ---- websocket: live updates to every paired tablet ----
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy()); // Node leaves upgraded sockets without an error handler
    // Browsers send the cookie from any page on this host, so a page on another port must not open the socket.
    const allowed = tablet ? tablet.allows(req, true) : auth.checkRequest(req) && sameOriginSocket(req);
    if (req.url !== '/ws' || !allowed) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate()); // a malformed frame must not take the server down
      ws.send(JSON.stringify({ type: 'hello', approvals: approvals.pending() }));
    });
  });

  function broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const c of wss.clients) if (c.readyState === 1) c.send(data);
  }

  runs.on('session', (session) => broadcast({ type: 'session', session: { ...session, running: runs.isRunning(session.id) }, summary: { ...sessionSummary(session), running: runs.isRunning(session.id) } }));
  runs.on('event', (e) => broadcast({ type: 'run.event', ...e }));
  if (tablet) schedules.on('change', () => broadcast({ type: 'schedules', schedules: schedules.list() }));
  approvals.on('request', (approval) => broadcast({ type: 'approval.request', approval }));
  approvals.on('resolved', (r) => broadcast({ type: 'approval.resolved', id: r.id, allow: r.allow }));

  function stopActivity() {
    runs.stopContinuations();
    repeats.stopTimers();
    schedules.stopTimers();
    mainChat.stopTimers();
    helpers.stopTimers();
    for (const id of runs.active.keys()) runs.cancel(id);
    for (const c of wss.clients) c.terminate();
  }

  server.on('listening', () => {
    runs.startContinuations();
    repeats.start();
    schedules.start();
    mainChat.start();
    helpers.start();
  });
  server.on('close', () => {
    stopActivity();
    ledger?.close();
    if (tablet && approvalServer.listening) approvalServer.close();
  });

  function shutdown(callback) {
    stopActivity();
    server.close(callback);
  }

  return { server, approvalServer, app, store, auth, approvals, runs, repeats, schedules, mainChat, helpers, broadcast, shutdown };
}
