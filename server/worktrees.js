import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError } from './runs.js';

const run = promisify(execFile);
const git = async (dir, ...args) => (await run('git', ['-C', dir, ...args], { windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
const real = (dir) => fs.realpathSync.native(dir).toLowerCase();

/**
 * A helper's own copy of a project: a new branch in a new git worktree, from the last commit.
 * Sketchpad makes it because Codex may not write to .git itself. Returns { dir, branch, projectId }.
 */
export async function createWorktree({ project, root, title, id }) {
  let top;
  try {
    top = await git(project.dir, 'rev-parse', '--show-toplevel');
    await git(project.dir, 'rev-parse', '--verify', 'HEAD');
  } catch {
    throw new HttpError(400, `${project.name} has no git commits to copy from. Set own_copy to false, and give only one helper at a time files to change there.`);
  }
  // A folder inside another repo would otherwise get a copy of that whole repo.
  if (real(top) !== real(project.dir)) throw new HttpError(400, `${project.name} is not a git repo of its own. Set own_copy to false.`);
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '') || 'job';
  const name = `${slug}-${id.split('-').at(-1)}`;
  const branch = `helper/${name}`;
  const dir = path.join(root, project.id.replace(/[^\w.-]+/g, '-'), name);
  await fs.promises.mkdir(path.dirname(dir), { recursive: true });
  try {
    await git(project.dir, 'worktree', 'add', '-b', branch, dir, 'HEAD');
  } catch (error) {
    throw new HttpError(500, `Could not make a git worktree: ${String(error.stderr || error.message).trim().split('\n').at(-1)}`);
  }
  return { dir, branch, projectId: project.id };
}

/** Undo createWorktree for a helper that never started. Git refuses if anything in it changed. */
export async function discardWorktree(project, { dir, branch }) {
  try {
    await git(project.dir, 'worktree', 'remove', dir);
    await git(project.dir, 'branch', '-d', branch);
  } catch (error) {
    console.error(`Could not remove the unused worktree ${dir}:`, error);
  }
}

/** Rule files in the folders above a project, which an agent working in a worktree elsewhere would not find. */
export function rulesAbove(dir) {
  const found = [];
  for (let at = path.dirname(dir); at !== path.dirname(at); at = path.dirname(at)) {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const file = path.join(at, name);
      if (fs.existsSync(file)) {
        found.push(file);
        break;
      }
    }
  }
  return found;
}
