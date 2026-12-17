import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * The OpenSSL to use for tablet certificates: SKETCHPAD_OPENSSL, then the copy inside
 * Git for Windows (wherever Git is installed), then `openssl` on PATH.
 */
export function findOpenSsl({
  env = process.env,
  exists = fs.existsSync,
  gitExecPath = () => execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(),
} = {}) {
  if (env.SKETCHPAD_OPENSSL) return env.SKETCHPAD_OPENSSL;
  const candidates = [];
  try {
    // <git>/mingw64/libexec/git-core -> <git>/usr/bin/openssl.exe
    const root = path.resolve(gitExecPath(), '..', '..', '..');
    candidates.push(path.join(root, 'usr', 'bin', 'openssl.exe'), path.join(root, 'mingw64', 'bin', 'openssl.exe'));
  } catch {
    // git is not on PATH
  }
  candidates.push('C:/Program Files/Git/usr/bin/openssl.exe');
  return candidates.find((file) => exists(file)) ?? 'openssl';
}
