export function projectPage(projectId) {
  return { view: 'projects', projectId: projectId === 'scratch' ? null : projectId, threadOpen: false };
}

/** The main chat, which has no sketch: its replies are the whole page. */
export const MAIN_PAGE = { view: 'main', threadOpen: true };

export function readPage(search, config, fallbackProjectId) {
  const params = new URLSearchParams(search);
  const requestedView = params.get('view');
  const sessionId = params.get('session');
  const projectId = params.get('project') ?? (requestedView ? null : fallbackProjectId);
  const project = config.projects.find((p) => p.id === projectId && p.id !== 'scratch');
  if (config.mainChat && requestedView === 'main') return MAIN_PAGE;
  const view = ['sketch', 'models', 'videos'].includes(requestedView) ? requestedView
    : config.projectControl && (requestedView === 'projects' || !sessionId) ? 'projects'
      : 'sketch';

  if (view === 'projects') return projectPage(project?.id);

  const replies = params.get('replies');
  const threadOpen = replies === '1' || (replies !== '0' && view === 'sketch' && Boolean(sessionId));
  return { view, sessionId, projectId: project?.id, threadOpen };
}

export function writePage(page, session, mode) {
  const url = new URL(window.location.href);
  const showSession = ['sketch', 'models', 'videos'].includes(page.view);
  const values = {
    view: page.view,
    project: showSession ? session.projectId : page.projectId,
    session: showSession ? session.id : null,
    replies: showSession ? (page.threadOpen ? '1' : '0') : null,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value == null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  if (url.href === window.location.href) return;
  if (mode === 'replace') window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
}
