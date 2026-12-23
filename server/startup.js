import fs from 'node:fs';
import path from 'node:path';
import { resolveCommand } from './agents/resolve-command.js';

const isFolder = (dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** False when an agent's CLI can't be found, by name on PATH or by its full path. */
export function commandFound(command, options) {
  return resolveCommand(command, options).file !== command || fs.existsSync(command);
}

/** Setup mistakes that would otherwise only show up later as a blank page, a missing project or a failed run. */
export function startupWarnings(config, { webDist, found = commandFound }) {
  const out = [];
  if (!fs.existsSync(path.join(webDist, 'index.html'))) {
    out.push('The web app is not built, so the tablet has no page to open. Run "npm run build", then start Sketchpad again.');
  }
  for (const root of config.projectRoots ?? []) {
    if (!isFolder(root)) out.push(`projectRoots: folder not found: ${root}`);
  }
  for (const project of config.extraProjects ?? []) {
    if (!isFolder(project.dir)) out.push(`extraProjects: folder not found for "${project.name}": ${project.dir}`);
  }
  for (const [id, agent] of Object.entries(config.agents ?? {})) {
    if (agent?.enabled && agent.command && !found(agent.command)) {
      out.push(`${agent.label ?? id} is turned on, but "${agent.command}" was not found. Set agents.${id}.command to its full path, or agents.${id}.enabled to false.`);
    }
  }
  return out;
}

/** What to tell the person when the server can't listen. */
export function listenProblem(error, { port, host }) {
  if (error.code === 'EADDRINUSE') {
    return `Port ${port} is already in use. Sketchpad may already be running (try http://localhost:${port}). Otherwise set another "port" in sketchpad.config.json.`;
  }
  return `Sketchpad could not listen on ${host}:${port}: ${error.message}`;
}
