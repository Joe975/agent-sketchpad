import fs from 'node:fs';
import path from 'node:path';

const NATIVE = ['.exe', '.com'];
const BATCH = ['.cmd', '.bat'];

/**
 * Turn an agent CLI name or path into something spawn() can run without a shell.
 * On Windows, npm installs CLIs as .cmd and .ps1 shims, which spawn() can't start directly.
 * A shim that launches a script or an exe is unwrapped to `node <script>` or the exe;
 * any other batch file runs through cmd.exe, as { batch }. Returns { file, args } where args go before the CLI's own.
 * Elsewhere, and when nothing is found, the command is returned unchanged so spawn() reports the error.
 */
export function resolveCommand(command, {
  platform = process.platform,
  env = process.env,
  exists = (file) => fs.existsSync(file) && fs.statSync(file).isFile(),
  read = (file) => fs.readFileSync(file, 'utf8'),
  node = process.execPath,
} = {}) {
  const unchanged = { file: command, args: [] };
  if (platform !== 'win32' || !command) return unchanged;
  const win = path.win32;
  const ext = win.extname(command).toLowerCase();
  const names = ext ? [command] : [...NATIVE, ...BATCH].map((e) => command + e);
  const dirs = /[\\/]/.test(command) ? [''] : (env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  let found = null;
  for (const dir of dirs) {
    for (const name of names) {
      const file = dir ? win.join(dir, name) : name;
      if (exists(file)) { found = file; break; }
    }
    if (found) break;
  }
  if (!found) return unchanged;
  const kind = win.extname(found).toLowerCase();
  if (!BATCH.includes(kind)) return { file: found, args: [] };

  // npm shims call "%dp0%\node_modules\...\cli.js" (through node) or a bundled .exe.
  const text = read(found);
  // The shim may also mention a node.exe next to itself, which is the interpreter, not the CLI.
  for (const [, relative] of text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:c?js|mjs|exe))"/gi)) {
    if (/^node\.exe$/i.test(relative)) continue;
    const file = win.join(win.dirname(found), relative);
    if (exists(file)) return /\.exe$/i.test(file) ? { file, args: [] } : { file: node, args: [file] };
  }
  return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c'], batch: found };
}

const CMD_SPECIAL = /[()\][%!^"`<>&|;, *?]/g;
const caret = (text) => text.replace(CMD_SPECIAL, '^$&');

/** One argument for a batch file: quoted for the CLI, then escaped twice, since cmd.exe reads it again where the file uses %*. */
function batchArgument(value) {
  const quoted = `"${String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return caret(caret(quoted));
}

/**
 * How to start an agent CLI: { file, args, options } for spawn() or execFile(). Batch files need their own
 * quoting, or cmd.exe runs parts of an argument, such as a chat title with "&" in it, as commands.
 */
export function commandLine(command, args, resolveOptions) {
  const run = resolveCommand(command, resolveOptions);
  if (!run.batch) return { file: run.file, args: [...run.args, ...args], options: {} };
  const line = [caret(run.batch), ...args.map(batchArgument)].join(' ');
  return { file: run.file, args: [...run.args, `"${line}"`], options: { windowsVerbatimArguments: true } };
}
