import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { readDraft, writeDraft } from './drafts.js';
import { markdown } from './safe-markdown.js';
import AgentOptions, { readChoices, rememberChoice, resolveChoice } from './AgentOptions.jsx';
import { readFavorites, writeFavorites, toggleFavorite, sortFavoritesFirst } from './favorites.js';
import { ContextMeter } from './ContextMeter.jsx';
import AttachPicker, { readAttachments, pasteFilesHandler } from './Attachments.jsx';
import { REPEAT_INTERVALS } from '../../shared/repeat.js';
import { defaultUntil, intervalLabel, repeatStatus } from './repeat-form.js';
import { ScheduleList, TimingFields } from './Schedules.jsx';
import { defaultTiming, timingReady, whenFrom } from './schedule-form.js';
import { groupByLead } from '../../shared/helpers.js';
import { openQuestions } from '../../shared/schedule.js';
import './projects.css';
import './helpers.css';

// Unflagged chats shown under Project activity before "Show all".
const RECENT_LIMIT = 8;

const activityLabel = (session) => ({
  running: 'Working', done: 'Done', error: 'Error', cancelled: 'Stopped', interrupted: 'Interrupted',
})[session.running ? 'running' : session.lastStatus] ?? 'Draft';

function ProjectDocument({ document }) {
  const html = useMemo(() => markdown.parse(document.text, { async: false }), [document.text]);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const body = useRef(null);
  // Collapsed to about five lines; the toggle only appears when there is more to show.
  useLayoutEffect(() => {
    const el = body.current;
    if (el) setOverflows(expanded || el.scrollHeight > el.clientHeight + 1);
  }, [html, expanded]);
  return (
    <>
      <div ref={body} className={`md project-markdown${expanded ? '' : ' collapsed'}`} dangerouslySetInnerHTML={{ __html: html }} />
      {overflows && (
        <button type="button" className="btn doc-toggle" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
      {document.truncated && <p className="muted">Showing the first 128 KB.</p>}
    </>
  );
}

function RenameForm({ session, onDone }) {
  const [title, setTitle] = useState(session.title);
  const [error, setError] = useState('');
  const save = async (event) => {
    event.preventDefault();
    if (!title.trim() || title.trim() === session.title) { onDone(); return; }
    try {
      await api(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'PATCH', body: { title } });
      onDone();
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form className="rename-form" onSubmit={save}>
      <input aria-label="Task name" value={title} maxLength={120} autoFocus
        onChange={(event) => setTitle(event.target.value)} />
      <button type="submit" className="btn">Save</button>
      <button type="button" className="btn" onClick={onDone}>Cancel</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function Activity({ sessions, agentLabels, onOpenRun, renamable = false }) {
  const [renaming, setRenaming] = useState(null);
  const [error, setError] = useState('');
  const remove = async (session) => {
    if (!window.confirm(`Delete "${session.title}" and its history?`)) return;
    try {
      await api(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'DELETE' });
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };
  const setFlag = async (session, flagged) => {
    try {
      await api(`/api/sessions/${encodeURIComponent(session.id)}`, { method: 'PATCH', body: { flagged } });
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <ul className="project-activity">
      {groupByLead(sessions).map(({ session, helpers }) => (
        <li key={session.id}>
          {renaming === session.id ? <RenameForm session={session} onDone={() => setRenaming(null)} /> : <>
            <button type="button" onClick={() => onOpenRun(session.id)}>
              <span className="activity-title"><b>{session.flagged && <span className="flag-mark" aria-label="Flagged">&#9873; </span>}{session.title}</b><small>{agentLabels[session.agent] ?? session.agent}</small></span>
              <span className="activity-meta">
                <ContextMeter context={session.context} />
                <span className={session.running ? 'run-state running' : 'run-state'}>{activityLabel(session)}</span>
              </span>
            </button>
            {renamable && <div className="activity-actions">
              <button type="button" className="btn rename-btn flag-btn" aria-pressed={Boolean(session.flagged)}
                aria-label={`${session.flagged ? 'Unflag' : 'Flag'} ${session.title}`}
                onClick={() => setFlag(session, !session.flagged)}>{session.flagged ? 'Unflag' : 'Flag'}</button>
              <button type="button" className="btn rename-btn" aria-label={`Rename ${session.title}`}
              onClick={() => setRenaming(session.id)}>Rename</button>
              <button type="button" className="btn rename-btn delete-btn" aria-label={`Delete ${session.title}`}
                onClick={() => remove(session)}>Delete</button>
            </div>}
          </>}
          {helpers.length > 0 && <details className="helper-rows" open={helpers.some((h) => h.running) || undefined}>
            <summary>{helpers.length} {helpers.length === 1 ? 'helper' : 'helpers'}{helpers.some((h) => h.running) ? `, ${helpers.filter((h) => h.running).length} working` : ''}</summary>
            <Activity sessions={helpers} agentLabels={agentLabels} onOpenRun={onOpenRun} renamable={renamable} />
          </details>}
        </li>
      ))}
      {error && <li role="alert">{error}</li>}
    </ul>
  );
}

/** Repeating instructions for this project, with Stop. */
function RepeatList({ repeats, onStop, onOpenRun }) {
  if (repeats.length === 0) return null;
  return (
    <section className="repeat-list" aria-label="Repeating instructions">
      <h3>Repeating</h3>
      <ul>
        {repeats.map((repeat) => (
          <li key={repeat.id}>
            <div>
              <span className="repeat-text">{repeat.text.split(/\r?\n/, 1)[0]}</span>
              <small>{repeatStatus(repeat)}</small>
              {repeat.error && <small role="alert">{repeat.error}</small>}
            </div>
            <div className="repeat-actions">
              {repeat.sessionIds.length > 0 && (
                <button type="button" className="btn" onClick={() => onOpenRun(repeat.sessionIds.at(-1))}>Latest run</button>
              )}
              {!repeat.endedAt && <button type="button" className="btn" onClick={() => onStop(repeat.id)}>Stop</button>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "Always allow" rules saved from the approval dialog for this project. */
function AllowedRules({ projectId, revision, agentLabels }) {
  const [rules, setRules] = useState([]);
  const [error, setError] = useState('');
  const path = `/api/approval-rules?projectId=${encodeURIComponent(projectId)}`;
  useEffect(() => {
    let current = true;
    api(path).then((list) => { if (current) setRules(list); }, () => {});
    return () => { current = false; };
  }, [path, revision]);
  if (rules.length === 0) return null;
  const remove = async (id) => {
    setError('');
    try {
      await api(`/api/approval-rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setRules((list) => list.filter((rule) => rule.id !== id));
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <details className="allowed-rules">
      <summary><h3>Allowed without asking ({rules.length})</h3></summary>
      <ul>
        {rules.map((rule) => (
          <li key={rule.id}>
            <div>
              <small>{agentLabels[rule.agent] ?? rule.agent} · {rule.toolName}</small>
              <code>{rule.kind === 'app' ? `${rule.description} (every project)` : rule.target ?? `Every ${rule.toolName} request`}</code>
            </div>
            <button type="button" className="btn" onClick={() => remove(rule.id)}>Remove</button>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

function ProjectDetail({ project, agents, agentLabels, sessions, schedules, onOpenRun, onStarted }) {
  const [details, setDetails] = useState(null);
  const [viewError, setViewError] = useState('');
  const [revision, setRevision] = useState(0);
  const [docName, setDocName] = useState('');
  const [agent, setAgent] = useState(agents[0]?.id ?? '');
  const [choices, setChoices] = useState(readChoices);
  const draftId = `project:${project.id}`;
  const [instruction, setInstruction] = useState(() => readDraft(draftId));
  const [files, setFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [uploadProgress, setUploadProgress] = useState(null);
  const [showAll, setShowAll] = useState(false);
  // '' runs now; 'once' and 'recurring' schedule it; a number repeats a fresh chat every that many minutes until `until`.
  const [run, setRun] = useState('');
  const scheduling = run === 'once' || run === 'recurring';
  const every = scheduling ? '' : run;
  const [timing, setTiming] = useState(defaultTiming);
  const scheduleRef = useRef(null);
  const [until, setUntil] = useState(defaultUntil);
  const [repeats, setRepeats] = useState([]);
  const flagged = sessions.filter((session) => session.flagged);
  const others = sessions.filter((session) => !session.flagged);
  // Counted by lead, so a chat's helpers never push other chats off the short list.
  const groups = groupByLead(others);
  const shown = showAll ? others : groups.slice(0, RECENT_LIMIT).flatMap(({ session, helpers }) => [session, ...helpers]);
  const projectPath = `/api/projects/${encodeURIComponent(project.id)}`;

  useEffect(() => {
    let current = true;
    api(projectPath).then((result) => {
      if (current) { setDetails(result); setViewError(''); }
    }, (error) => {
      if (current) setViewError(error.message);
    });
    return () => { current = false; };
  }, [projectPath, revision]);

  // New runs arrive as new sessions, so refetch when the session count changes.
  useEffect(() => {
    let current = true;
    api(`${projectPath}/repeats`).then((list) => { if (current) setRepeats(list); }, () => {});
    return () => { current = false; };
  }, [projectPath, revision, sessions.length]);

  const stopRepeat = async (id) => {
    try {
      const stopped = await api(`/api/repeats/${encodeURIComponent(id)}/stop`, { method: 'POST' });
      setRepeats((list) => list.map((repeat) => (repeat.id === id ? stopped : repeat)));
    } catch (error) {
      setSendError(error.message);
    }
  };

  const document = details?.documents.find((doc) => doc.name === docName) ?? details?.documents[0];
  const models = agents.find((option) => option.id === agent)?.models ?? [];
  const choice = resolveChoice(models, choices[agent]);

  const submit = async (event) => {
    event.preventDefault();
    setSending(true);
    setSendError('');
    try {
      let sessionId;
      if (scheduling) {
        await api(`${projectPath}/schedules`, { method: 'POST', body: { agent, text: instruction, ...choice, when: whenFrom(run, timing) } });
        rememberChoice(agent, choice);
        setInstruction('');
        setRun('');
        onStarted();
        scheduleRef.current?.scrollIntoView({ block: 'start' });
        return;
      }
      if (every) {
        const result = await api(`${projectPath}/repeats`, {
          method: 'POST',
          body: { agent, text: instruction, ...choice, everyMinutes: Number(every), until: new Date(until).getTime() },
        });
        sessionId = result.sessionId;
        setRepeats((list) => [...list, result.repeat]);
        setRun('');
      } else {
        ({ sessionId } = await api(`${projectPath}/updates`, {
          method: 'POST',
          body: { agent, text: instruction, ...choice, attachments: await readAttachments(files, setUploadProgress) },
        }));
      }
      rememberChoice(agent, choice);
      setInstruction('');
      writeDraft(draftId, '');
      setFiles([]);
      onStarted();
      await onOpenRun(sessionId);
    } catch (error) {
      setSendError(error.message);
    } finally {
      setSending(false);
      setUploadProgress(null);
    }
  };

  return (
    <article className="project-detail">
      <div className="project-detail-heading">
        <h2>{project.name}</h2>
        <button type="button" className="btn" onClick={() => setRevision((value) => value + 1)}>Refresh</button>
      </div>
      {details?.links?.length > 0 && (
        <nav className="project-links" aria-label="Project links">
          {details.links.map((link) => (
            <a key={link.url} className="btn" href={link.url} target="_blank" rel="noopener noreferrer">
              {link.label}<small>{link.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</small>
            </a>
          ))}
        </nav>
      )}
      <div ref={scheduleRef}><ScheduleList schedules={schedules} agentLabels={agentLabels} onOpenRun={onOpenRun} /></div>
      <section aria-label="Project documents" className="project-docs">
        {viewError && <p role="alert">{viewError}</p>}
        {!details && !viewError && <p role="status">Loading project…</p>}
        {document && <>
          <div className="project-doc-tabs" aria-label="Project documents">
            {details.documents.map((doc) => (
              <button key={doc.name} className="btn" type="button" aria-pressed={doc.name === document.name}
                onClick={() => setDocName(doc.name)}>{doc.name}</button>
            ))}
          </div>
          <ProjectDocument key={document.name} document={document} />
        </>}
        {details && !document && <p className="muted">No status, task or README files found.</p>}
      </section>
      <div className="project-detail-columns">
        <section>
          <h3>Recent commits</h3>
          {details?.commits.length > 0 ? (
            <ul className="project-commits">
              {details.commits.map((commit) => (
                <li key={commit.id}><span>{commit.subject}</span><small>{commit.id} / {commit.date}</small></li>
              ))}
            </ul>
          ) : details && <p className="muted">No commits available.</p>}
        </section>
        <section>
          <h3>Project activity</h3>
          {flagged.length > 0 && <>
            <h4 className="activity-group">Flagged</h4>
            <Activity sessions={flagged} agentLabels={agentLabels} onOpenRun={onOpenRun} renamable />
          </>}
          {flagged.length > 0 && others.length > 0 && <h4 className="activity-group">Recent</h4>}
          {others.length > 0 && <>
            <Activity sessions={shown} agentLabels={agentLabels} onOpenRun={onOpenRun} renamable />
            {groups.length > RECENT_LIMIT && (
              <button type="button" className="btn doc-toggle" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)}>
                {showAll ? 'Show fewer' : `Show all ${others.length}`}
              </button>
            )}
          </>}
          {sessions.length === 0 && <p className="muted">No Sketchpad sessions for this project.</p>}
        </section>
      </div>
      <RepeatList repeats={repeats} onStop={stopRepeat} onOpenRun={onOpenRun} />
      <AllowedRules projectId={project.id} revision={revision} agentLabels={agentLabels} />
      <form className="project-update" onSubmit={submit}>
        <h3>Give an instruction</h3>
        <label htmlFor="project-instruction">What should the agent do in {project.name}?</label>
        <textarea id="project-instruction" value={instruction} onChange={(event) => { setInstruction(event.target.value); writeDraft(draftId, event.target.value); }}
          onPaste={pasteFilesHandler(files, setFiles, sending)} rows="4" maxLength={8000} />
        <AttachPicker files={files} onChange={setFiles} disabled={sending} progress={uploadProgress} />
        <div className="project-send">
          <label>Agent
            <select value={agent} disabled={sending} onChange={(event) => setAgent(event.target.value)}>
              {agents.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          <AgentOptions models={models} choice={choice} disabled={sending}
            onChange={(picked) => setChoices((current) => ({ ...current, [agent]: picked }))} />
          <label>Run
            <select aria-label="Run" value={run} disabled={sending} onChange={(event) => { setRun(event.target.value); setTiming(defaultTiming()); }}>
              <option value="">Now</option>
              {/* A server from before scheduled tasks sends no list. */}
              {schedules && <option value="once">Later, once</option>}
              {schedules && <option value="recurring">Recurring</option>}
              {REPEAT_INTERVALS.map((minutes) => <option key={minutes} value={minutes}>Repeat every {intervalLabel(minutes)}</option>)}
            </select>
          </label>
          {every && <label>Until
            <input type="datetime-local" aria-label="Until" value={until} disabled={sending} required
              onChange={(event) => setUntil(event.target.value)} />
          </label>}
          {scheduling && <TimingFields type={run} timing={timing} onChange={setTiming} disabled={sending} />}
          <button type="submit" className="btn"
            disabled={sending || !agent || (scheduling ? !instruction.trim() || files.length > 0 || !timingReady(run, timing) : every ? !instruction.trim() || files.length > 0 || !until : !instruction.trim() && !files.length)}>
            {sending ? 'Starting…' : scheduling ? 'Schedule' : every ? 'Start repeating' : 'Start update'}
          </button>
        </div>
        {every && <p className="muted repeat-help">
          Starts a fresh chat with this instruction now, then every {intervalLabel(Number(every))} until the end time.
          It waits while the last run is still working. The agent can stop the repeat when the work is done.
          {files.length > 0 && ' Remove the attached files to repeat; repeats are text only.'}
        </p>}
        {scheduling && <p className="muted repeat-help">
          An explorer looks through the project now, without changing anything, and writes a plan and any questions.
          The run goes ahead {run === 'once' ? 'at that time' : 'each time'} whether or not you answer. Steps that can't be undone, such as publishing, wait for your OK unless you ask for them here.
          {files.length > 0 && ' Remove the attached files to schedule it; scheduled tasks are text only.'}
        </p>}
        {sendError && <p role="alert">{sendError}</p>}
      </form>
    </article>
  );
}

export default function Projects({ projects, agents, agentLabels, sessions, schedules, selected, onSelect, onOpenRun, onStarted }) {
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState(readFavorites);
  const repos = projects.filter((project) => project.id !== 'scratch');
  const matches = sortFavoritesFirst(repos.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase())), favorites);
  const flip = (id) => setFavorites((current) => { const next = toggleFavorite(current, id); writeFavorites(next); return next; });
  const project = repos.find((entry) => entry.id === selected);
  const active = sessions.filter((session) => session.running);
  const names = Object.fromEntries(projects.map((entry) => [entry.id, entry.name]));
  const asking = {};
  for (const schedule of schedules ?? []) asking[schedule.projectId] = (asking[schedule.projectId] ?? 0) + openQuestions(schedule);
  const dots = {};
  for (const session of sessions) {
    if (session.running) dots[session.projectId] = 'running';
    else if (session.unseen && !dots[session.projectId]) dots[session.projectId] = 'unseen';
  }
  return (
    <div className={`project-workspace${project ? ' has-project' : ''}`}>
      <aside className="project-index" aria-label="Project list">
        <h1>Projects</h1>
        <input type="search" aria-label="Find a project" placeholder="Find a project" value={query}
          onChange={(event) => setQuery(event.target.value)} />
        <ul className="project-list">
          {matches.map((entry) => <li key={entry.id}>
            <button type="button" aria-current={entry.id === selected ? 'true' : undefined}
              onClick={() => onSelect(entry.id)}>
              <span className="project-name">{entry.name}</span>
              {asking[entry.id] > 0 && <span className="schedule-open" title="Questions about scheduled tasks" aria-label={`${asking[entry.id]} open ${asking[entry.id] === 1 ? 'question' : 'questions'}`}>{asking[entry.id]}</span>}
              {dots[entry.id] && <span className={`project-dot ${dots[entry.id]}`} role="img"
                aria-label={dots[entry.id] === 'running' ? 'Agent running' : 'Finished, not viewed'} />}
            </button>
            <button type="button" className="fav-btn" aria-pressed={favorites.includes(entry.id)}
              aria-label={`${favorites.includes(entry.id) ? 'Unpin' : 'Pin'} ${entry.name}`}
              title={favorites.includes(entry.id) ? 'Unpin' : 'Pin to top'} onClick={() => flip(entry.id)}>
              {favorites.includes(entry.id) ? <>&#9733;</> : <>&#9734;</>}
            </button>
          </li>)}
        </ul>
        {matches.length === 0 && <p className="muted">No matching projects.</p>}
      </aside>
      <div className="project-sheet">
        {project && <button className="btn project-back" type="button" onClick={() => onSelect(null)}>All projects</button>}
        {active.length > 0 && <section className="project-active">
          <h2>Running now</h2>
          <Activity sessions={active} agentLabels={agentLabels} onOpenRun={onOpenRun} />
        </section>}
        {project ? (
          <ProjectDetail key={project.id} project={project} agents={agents} agentLabels={agentLabels}
            sessions={sessions.filter((session) => session.projectId === project.id)}
            schedules={schedules?.filter((schedule) => schedule.projectId === project.id)}
            onOpenRun={onOpenRun} onStarted={onStarted} />
        ) : <>
          <ScheduleList schedules={schedules} projectNames={names} agentLabels={agentLabels} onOpenRun={onOpenRun} />
          <p className="project-empty">Choose a project to see its status, tasks and activity.</p>
        </>}
      </div>
    </div>
  );
}
