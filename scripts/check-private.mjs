// Scans tracked and staged files, commit authors and commit messages, for personal data before it is published.
// Generic rules live here. Your own names, hosts and paths go in a patterns file outside the repo:
//   %USERPROFILE%/.config/sketchpad/private-patterns.txt  (or set SKETCHPAD_PRIVATE_PATTERNS)
// One case-insensitive regular expression per line; lines starting with # are comments.
// A line "allow-commit <full 40-character hash>" accepts the author and committer of that one published commit.
// Files and commit messages are still checked, and so is every other commit.
// Run: npm run check:private. Exit code 1 means something matched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ALLOWED_EMAIL = /@(?:users\.noreply\.github\.com|example\.(?:com|org|net|test)|anthropic\.com|github\.com)$/i;
const ALLOWED_IP = /^192\.168\.1\.(?:50|51|x)$/;
// A file with this marker holds deliberate examples of what the generic rules catch (their own tests).
const GENERIC_EXAMPLES_MARKER = 'check-private: generic examples';
const ALLOWED_USER_DIR = /^(?:sam|example|user|you|name|<[^>]+>)$/i;

/** Built-in rules: emails, private LAN addresses and Windows user folders, minus documentation examples. */
export const GENERIC_RULES = [
  { name: 'email address', pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/g, allow: (m) => ALLOWED_EMAIL.test(m) },
  { name: 'private IP address', pattern: /\b(?:192\.168\.\d{1,3}\.(?:\d{1,3}|x)|10\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g, allow: (m) => ALLOWED_IP.test(m) },
  { name: 'Windows user folder', pattern: /[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s"'`]+)/g, allow: (_m, user) => ALLOWED_USER_DIR.test(user) },
];

const ALLOW_COMMIT = /^allow-commit\b/i;

function settingLines(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

export function personalRules(text) {
  return settingLines(text).filter((line) => !ALLOW_COMMIT.test(line))
    .map((source) => ({ name: `personal pattern /${source}/`, pattern: new RegExp(source, 'gi') }));
}

/** Full hashes of the commits whose author and committer are accepted. */
export function allowedCommits(text) {
  return new Set(settingLines(text).filter((line) => ALLOW_COMMIT.test(line)).map((line) => {
    const hash = /^allow-commit\s+([0-9a-f]{40})$/i.exec(line)?.[1];
    if (!hash) throw new Error(`Use the full 40-character commit hash: ${line}`);
    return hash.toLowerCase();
  }));
}

/** Matches in one file's text: [{ line, rule, match }]. */
export function scanText(text, rules) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const rule of rules) {
      for (const m of line.matchAll(rule.pattern)) {
        if (!rule.allow?.(m[0], m[1])) hits.push({ line: index + 1, rule: rule.name, match: m[0] });
      }
    }
  });
  return hits;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** File contents as text. Binary files (images, models) are read byte for byte so embedded text such as metadata is still checked. */
export function fileText(buffer) {
  return buffer.toString(buffer.includes(0) ? 'latin1' : 'utf8');
}

/** Problems found in a repository's files and history, as printable lines. */
export function scanRepo(root, personal, allowed = new Set()) {
  const rules = [...GENERIC_RULES, ...personal];
  const files = new Set([...git(['ls-files', '-z'], root).split('\0'), ...git(['diff', '--cached', '--name-only', '-z'], root).split('\0')]);
  const problems = [];
  for (const file of files) {
    if (!file || file === 'pnpm-lock.yaml') continue;
    const full = path.join(root, file);
    if (!fs.existsSync(full)) continue;
    const text = fileText(fs.readFileSync(full));
    const fileRules = text.includes(GENERIC_EXAMPLES_MARKER) ? personal : rules;
    for (const hit of scanText(text, fileRules)) problems.push(`${file}:${hit.line}: ${hit.rule}: ${hit.match}`);
  }
  let log = '';
  try { log = git(['log', '--all', '--format=%H %an <%ae>%n%H %cn <%ce>'], root); } catch { /* no commits yet */ }
  const authors = new Set(log.split('\n').filter((line) => !allowed.has(line.slice(0, 40))).map((line) => line.slice(41)));
  for (const hit of scanText([...authors].join('\n'), rules)) problems.push(`commit author: ${hit.rule}: ${hit.match}`);
  let messages = '';
  try { messages = git(['log', '--all', '--format=%B'], root); } catch { /* no commits yet */ }
  for (const hit of scanText(messages, rules)) problems.push(`commit message: ${hit.rule}: ${hit.match}`);
  return { problems, fileCount: files.size };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const patternsFile = process.env.SKETCHPAD_PRIVATE_PATTERNS
    || path.join(os.homedir(), '.config', 'sketchpad', 'private-patterns.txt');
  const settings = fs.existsSync(patternsFile) ? fs.readFileSync(patternsFile, 'utf8') : '';
  const personal = personalRules(settings);
  if (!personal.length) console.warn(`No personal patterns at ${patternsFile}; running generic checks only.`);
  const { problems, fileCount } = scanRepo(root, personal, allowedCommits(settings));
  if (problems.length) {
    console.error(`Possible personal data (${problems.length}):\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`No personal data found in ${fileCount} files (${personal.length} personal patterns).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
