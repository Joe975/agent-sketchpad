import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const git = promisify(execFile);
const DOCUMENTS = ['STATUS.md', 'PROGRESS.md', 'TASKS.md', 'TODO.md', 'README.md'];
const MAX_BYTES = 128 * 1024;

async function readDocument(dir, name) {
  const file = path.join(dir, name);
  try {
    const entry = await fs.lstat(file);
    if (!entry.isFile()) return null;
    const handle = await fs.open(file, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(entry.size, MAX_BYTES));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return { name, text: buffer.subarray(0, bytesRead).toString('utf8'), truncated: entry.size > MAX_BYTES };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return null;
    throw error;
  }
}

async function recentCommits(dir) {
  try {
    const { stdout } = await git('git', ['-C', dir, 'log', '-5', '--format=%h%x09%cs%x09%s', '--'], {
      timeout: 2500,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    return stdout.trimEnd().split(/\r?\n/).filter(Boolean).map((line) => {
      const [id, date, ...subject] = line.split('\t');
      return { id, date, subject: subject.join('\t') };
    });
  } catch {
    return [];
  }
}

/** owner/repo from a GitHub remote (https or ssh form), or null for anything else. */
export function parseGithubRemote(remote) {
  const match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(remote ?? '').trim());
  return match ? { owner: match[1], repo: match[2] } : null;
}

function isWebUrl(value) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  return Boolean(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password);
}

/** The repo link plus any public site GitHub knows about (Pages and the repo's homepage field). */
export function linksFor({ owner, repo }, info) {
  const links = [{ label: 'Repository', url: `https://github.com/${owner}/${repo}` }];
  if (info?.has_pages) {
    const root = repo.toLowerCase() === `${owner.toLowerCase()}.github.io`;
    links.push({ label: 'Site', url: `https://${owner.toLowerCase()}.github.io/${root ? '' : `${repo}/`}` });
  }
  if (isWebUrl(info?.homepage) && !links.some((link) => link.url === info.homepage)) {
    links.push({ label: 'Homepage', url: info.homepage });
  }
  return links;
}

const linkCache = new Map();
const LINK_TTL_MS = 30 * 60 * 1000;

async function githubInfo({ owner, repo }) {
  const response = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'sketchpad' },
    signal: AbortSignal.timeout(2500),
  });
  return response.ok ? response.json() : null;
}

async function remoteUrl(dir) {
  try {
    const { stdout } = await git('git', ['-C', dir, 'remote', 'get-url', 'origin'], { timeout: 2500, windowsHide: true });
    return stdout.trim();
  } catch {
    return '';
  }
}

async function projectLinks(project, getInfo) {
  const repo = parseGithubRemote(await remoteUrl(project.dir));
  if (!repo) return [];
  const key = `${repo.owner}/${repo.repo}`;
  const cached = linkCache.get(key);
  if (cached && Date.now() - cached.at < LINK_TTL_MS) return cached.links;
  let info = null;
  try {
    info = await getInfo(repo);
  } catch {
    // Offline or rate limited: show the repository link alone and retry next time.
    return linksFor(repo, null);
  }
  const links = linksFor(repo, info);
  linkCache.set(key, { at: Date.now(), links });
  return links;
}

export async function projectView(project, { getInfo = githubInfo } = {}) {
  const [docs, commits, links] = await Promise.all([
    Promise.all(DOCUMENTS.map((name) => readDocument(project.dir, name))),
    recentCommits(project.dir),
    projectLinks(project, getInfo),
  ]);
  return { documents: docs.filter(Boolean), commits, links };
}
