// check-private: generic examples
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GENERIC_RULES, allowedCommits, fileText, personalRules, scanRepo, scanText } from '../scripts/check-private.mjs';

test('generic rules flag real emails, LAN addresses and user folders but allow documentation examples', () => {
  const text = [
    'mail someone@gmail.com',
    'ok 123+someone@users.noreply.github.com and sam@example.com and pnpm@11.25.0',
    'open https://192.168.4.7:8830',
    'ok https://192.168.1.50:8830 or http://192.168.1.x:8830 or 127.0.0.1',
    'see C:/Users/alex/project and C:\\Users\\alex\\x',
    'ok C:/Users/sam/source/repos',
  ].join('\n');
  const hits = scanText(text, GENERIC_RULES);
  assert.deepEqual(hits.map((h) => [h.line, h.rule]), [
    [1, 'email address'], [3, 'private IP address'], [5, 'Windows user folder'], [5, 'Windows user folder'],
  ]);
});

test('personal patterns come from a file, ignore comments and match case-insensitively', () => {
  const rules = personalRules('# my machine\nMYDESK\n\nsecret-project\n');
  assert.equal(rules.length, 2);
  assert.deepEqual(scanText('Runs on mydesk\nnothing here\nthe Secret-Project repo', rules).map((h) => h.line), [1, 3]);
});

test('binary files are still scanned for embedded text', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), Buffer.from('tEXtAuthor\0MYDESK'), Buffer.from([0xff, 0])]);
  assert.deepEqual(scanText(fileText(png), personalRules('MYDESK')).map((h) => h.match), ['MYDESK']);
});

test('commit messages are scanned as well as files and authors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-private-'));
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Sam', '-c', 'user.email=sam@example.com', ...args], { cwd: dir });
    git('init', '-q');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'nothing personal\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'Tested on MYDESK');
    assert.deepEqual(scanRepo(dir, personalRules('MYDESK')).problems, ['commit message: personal pattern /MYDESK/: MYDESK']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('allow-commit accepts the author of that one commit and nothing else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-private-'));
  try {
    const git = (name, ...args) => execFileSync('git', ['-c', `user.name=${name}`, '-c', 'user.email=sam@example.com', ...args], { cwd: dir, encoding: 'utf8' });
    const commit = (name, message) => {
      git(name, 'commit', '-q', '--allow-empty', '-m', message);
      return git(name, 'rev-parse', 'HEAD').trim();
    };
    const author = 'commit author: personal pattern /MYNAME/: MYNAME';
    git('Sam', 'init', '-q');
    const first = commit('MYNAME', 'first');
    const settings = `MYNAME\nallow-commit ${first}\n`;
    const scan = () => scanRepo(dir, personalRules(settings), allowedCommits(settings)).problems;
    assert.deepEqual(scanRepo(dir, personalRules(settings)).problems, [author]);
    assert.deepEqual(scan(), []);

    fs.writeFileSync(path.join(dir, 'a.txt'), 'by MYNAME\n');
    git('Sam', 'add', 'a.txt');
    assert.deepEqual(scan(), ['a.txt:1: personal pattern /MYNAME/: MYNAME']);
    git('Sam', 'rm', '-q', '-f', 'a.txt');
    commit('Sam', 'from MYNAME');
    assert.deepEqual(scan(), ['commit message: personal pattern /MYNAME/: MYNAME']);
    commit('MYNAME', 'second');
    assert.deepEqual(scan(), [author, 'commit message: personal pattern /MYNAME/: MYNAME']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('allow-commit needs a full commit hash', () => {
  assert.throws(() => allowedCommits('allow-commit c71aabc'), /full 40-character/);
  assert.throws(() => allowedCommits('allow-commit'), /full 40-character/);
});
