import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Decides whether a command Codex wants to run outside its sandbox does nothing but record work
// in the project's own Git history, so one "Always allow Git commits" rule can cover it.
// It reads a small part of PowerShell. Anything it does not recognise is not a commit, and is asked.

/** Split a command line quoted the POSIX way, as Codex reports it. Null when the quoting is unfinished. */
export function shellWords(line) {
  const words = [];
  let word = null;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else if (c === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) return null;
      word = (word ?? '') + line.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      word ??= '';
      for (i += 1; line[i] !== '"'; i += 1) {
        if (i >= line.length) return null;
        if (line[i] === '\\' && '\\"$`'.includes(line[i + 1] ?? ' ')) i += 1;
        word += line[i];
      }
    } else {
      if (c === '\\') i += 1;
      if (i >= line.length) return null;
      word = (word ?? '') + line[i];
    }
  }
  if (word !== null) words.push(word);
  return words;
}

/** The script inside `pwsh -Command <script>`, or null for any other command. */
export function powershellScript(command) {
  const words = shellWords(command);
  if (words?.length !== 3 || words[1].toLowerCase() !== '-command') return null;
  // Only a PowerShell from a folder the sandbox cannot write to, not a look-alike in the project.
  const exe = path.win32.normalize(words[0]).toLowerCase();
  return /^c:\\(program files\\(.*\\)?|windows\\system32\\windowspowershell\\v1\.0\\)(pwsh|powershell)\.exe$/.test(exe) ? words[2] : null;
}

const CHECK = /^if\s*\(\s*(?:\$LASTEXITCODE\s+-ne\s+0|-not\s+\$\?|!\s*\$\?)\s*\)\s*\{\s*exit(?:\s+(?:\d+|\$LASTEXITCODE))?\s*\}/i;
const EXIT = /^exit(?:\s+(?:\d+|\$LASTEXITCODE))?(?=\s*(?:[;\n}]|$))/i;
const IF_OK = /^if\s*\(\s*(?:\$LASTEXITCODE\s+-eq\s+0|\$\?)\s*\)\s*\{/i;
// A helper that only hands its arguments to git, which Codex likes to define: function Invoke-RepoGit { git -C $repo @args }
const HELPER = /^function\s+(?!set-location\b)([a-z]+-[a-z]+)\s*\{\s*git([ \t][^{}\n;]*?)[ \t]@args\s*\}/i;
const ASSIGN = /^\$(?!ps)(\w+)[ \t]*=[ \t]*/i; // not $PS..., which can change how arguments are passed
const ESCAPES = { n: '\n', t: '\t', '"': '"', '`': '`', $: '$', "'": "'" };

/** The script as steps, { args } for a git call and { cd } for a change of folder, or null if it holds anything else. */
export function gitSteps(script) {
  // PowerShell also takes curly quotes as quotes, so text holding them is not worth judging.
  if (/[\u2018-\u201f\0]/.test(script)) return null;
  let text = script.replace(/\r\n?/g, '\n');
  const vars = new Map();
  const helpers = new Map(); // name -> the arguments it puts first, as text
  const steps = [];
  let at = 0;
  const rest = () => text.slice(at);
  const take = (pattern) => {
    const m = pattern.exec(rest());
    if (m) at += m[0].length;
    return m;
  };

  /** A quoted string with nothing to expand in it, or undefined. */
  function string() {
    const single = take(/^'((?:[^']|'')*)'/);
    if (single) return single[1].replaceAll("''", "'");
    const double = take(/^"((?:[^"`$]|`[nt"`$'])*)"/);
    return double ? double[1].replace(/`(.)/g, (_, c) => ESCAPES[c]) : undefined;
  }
  function literal() {
    if (!take(/^@\(\s*/)) return string();
    const list = [];
    while (!take(/^\)/)) {
      const value = string();
      if (value === undefined) return undefined;
      list.push(value);
      if (!take(/^\s*,\s*/) && !/^\s*\)/.test(rest())) return undefined;
      take(/^\s+/);
    }
    return list;
  }
  function args() {
    const out = [];
    while (take(/^[ \t]+/) && !/^(?:[;\n}]|&&|$)/.test(rest())) {
      const variable = take(/^\$(\w+)/);
      const value = variable ? vars.get(variable[1].toLowerCase()) : string() ?? take(/^[\w./:\\=+^-]+/)?.[0];
      if (value === undefined) return null;
      if (!/^(?:[ \t;\n}]|&&|$)/.test(rest())) return null; // glued to something else
      out.push(...[value].flat());
    }
    return out;
  }

  /** The arguments a helper puts first, with the variables as they are when it is called. */
  function helperArgs(name) {
    const outer = { text, at };
    text = helpers.get(name);
    at = 0;
    const list = args();
    const whole = at >= text.length;
    ({ text, at } = outer);
    return whole ? list : null;
  }
  function call(list) {
    // Windows PowerShell passes quotes, empty arguments and a closing backslash on wrongly.
    if (!list || list.some((a) => !a || a.includes('"') || a.endsWith('\\'))) return false;
    steps.push({ args: list });
    return true;
  }
  /** A git call, direct or through a helper. */
  function git() {
    if (take(/^git(?=[ \t])/)) return call(args());
    const name = /^[a-z]+-[a-z]+(?=[ \t])/i.exec(rest())?.[0];
    if (!name || !helpers.has(name.toLowerCase())) return false;
    at += name.length;
    const first = helperArgs(name.toLowerCase());
    const own = args();
    if (!first || !own) return false;
    // PowerShell may swallow a `--` given to a function, so the call has to be fine both ways.
    const end = own.indexOf('--');
    return call([...first, ...own]) && (end < 0 || call([...first, ...own.toSpliced(end, 1)]));
  }
  /** Things that always run, so not allowed inside an if: a variable, a helper, a change of folder. */
  function setup() {
    const assign = take(ASSIGN);
    if (assign) {
      const value = literal();
      if (value === undefined) return false;
      vars.set(assign[1].toLowerCase(), value);
      return true;
    }
    const helper = take(HELPER);
    if (helper) {
      helpers.set(helper[1].toLowerCase(), helper[2]);
      return true;
    }
    if (!take(/^Set-Location(?=[ \t])/i)) return false;
    const to = args();
    if (to?.length !== 1 || to[0].startsWith('-')) return false;
    steps.push({ cd: to[0] });
    return true;
  }

  let inIf = false;
  for (;;) {
    take(/^[\s;]+/);
    if (inIf && take(/^\}/)) inIf = false;
    else if (at >= text.length) return inIf ? null : steps;
    else if (!inIf && take(IF_OK)) {
      inIf = true;
      continue;
    } else if (!take(CHECK) && !take(EXIT) && !(!inIf && setup()) && !git()) return null;
    if (!take(/^[ \t]*(?:[;\n]|&&(?=\s*git\s)|$)/) && !(inIf && /^\s*\}/.test(rest()))) return null;
  }
}

// Per command: the options that may appear, and those that take the next argument as a value.
// Left out on purpose, so they are asked: --amend, --no-verify, --force, --abort, --output, merge strategies.
const COMMANDS = {
  add: { writes: true, flags: ['-A', '--all', '-u', '--update', '-v', '--verbose', '-N', '--intent-to-add'] },
  commit: { writes: true, values: ['-m', '--message', '-am', '-F', '--file'],
    flags: ['-a', '--all', '-o', '--only', '-i', '--include', '-q', '--quiet', '-s', '--signoff', '--allow-empty', '--no-edit'] },
  merge: { writes: true, values: ['-m'], flags: ['--no-ff', '--ff', '--ff-only', '--no-edit', '--squash', '--no-commit', '--continue', '--stat', '-q', '--quiet'] },
  status: { flags: ['-s', '--short', '-b', '--branch', '-sb', '--porcelain'] },
  diff: { flags: ['--cached', '--staged', '--check', '--stat', '--shortstat', '--name-only', '--name-status', '--quiet'] },
  log: { values: ['-n'], flags: ['--oneline', '--stat', '-1', '-2', '-3', '-5', '-10'] },
  show: { flags: ['--oneline', '--stat', '--name-only', '--name-status'] },
  'rev-parse': { flags: ['--short', '--abbrev-ref', '--verify'] },
};

/** One git call as { dir, writes }, or null when it is not on the list. */
function readCall(args, cwd) {
  let dir = cwd;
  let i = 0;
  for (; args[i]?.startsWith('-'); i += 1) {
    if (args[i] === '--no-pager') continue;
    const value = args[i + 1];
    if (args[i] === '-C' && value) dir = path.resolve(dir, value);
    else if (args[i] !== '-c' || !value?.startsWith('safe.directory=')) return null;
    i += 1;
  }
  const command = Object.hasOwn(COMMANDS, args[i] ?? '') ? COMMANDS[args[i]] : null;
  if (!command) return null;
  for (i += 1; i < args.length && args[i] !== '--'; i += 1) {
    if (command.values?.includes(args[i])) i += 1;
    else if (args[i].startsWith('-') && !command.flags.includes(args[i])) return null;
  }
  return { dir, writes: Boolean(command.writes) };
}

const real = (dir) => fs.realpathSync.native(dir).toLowerCase();

/** Hooks can run project files, which Codex can edit, so a commit there could do anything. */
function hasHooks(dir) {
  const hooks = execFileSync('git', ['-C', dir, 'rev-parse', '--git-path', 'hooks'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim();
  const folder = path.resolve(dir, hooks);
  return fs.existsSync(folder) && fs.readdirSync(folder).some((name) => !name.endsWith('.sample'));
}

/** True when the script only stages, commits or merges in the project's own repo, with no hooks to run. */
export function onlyCommits(script, { cwd, projectDir }) {
  try {
    let here = cwd ?? projectDir;
    const calls = [];
    for (const { cd, args } of gitSteps(script) ?? []) {
      if (cd) {
        here = path.resolve(here, cd);
        real(here); // throws if missing: PowerShell would then carry on in the old folder
      } else calls.push(readCall(args, here));
    }
    if (!calls.some((call) => call?.writes) || calls.includes(null)) return false;
    // Another repo, or a linked worktree, can carry settings of its own that run programs.
    const project = real(projectDir);
    if (!calls.every((call) => real(call.dir) === project)) return false;
    return fs.statSync(path.join(projectDir, '.git')).isDirectory() && !hasHooks(projectDir);
  } catch {
    return false;
  }
}
