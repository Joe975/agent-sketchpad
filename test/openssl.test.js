import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { findOpenSsl } from '../server/openssl.js';

test('OpenSSL comes from the override, then wherever Git is installed, then PATH', () => {
  const perUser = path.resolve('D:/Users/sam/AppData/Local/Programs/Git/usr/bin/openssl.exe');
  const gitExecPath = () => 'D:/Users/sam/AppData/Local/Programs/Git/mingw64/libexec/git-core';
  assert.equal(findOpenSsl({ env: { SKETCHPAD_OPENSSL: 'X:/ssl.exe' }, gitExecPath, exists: () => true }), 'X:/ssl.exe');
  assert.equal(findOpenSsl({ env: {}, gitExecPath, exists: (f) => f === perUser }), perUser);
  const noGit = () => { throw new Error('git not found'); };
  assert.equal(findOpenSsl({ env: {}, gitExecPath: noGit, exists: () => false }), 'openssl');
});
