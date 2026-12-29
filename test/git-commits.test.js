import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitSteps, onlyCommits, powershellScript, shellWords } from '../server/agents/git-commits.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-git-'));
const repo = path.join(root, 'garden');
const other = path.join(root, 'other');
for (const dir of [repo, other]) execFileSync('git', ['init', '-q', dir]);
fs.mkdirSync(path.join(repo, 'src'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const allowed = (script, cwd = repo) => onlyCommits(script, { cwd, projectDir: repo });

test('the script Codex really used to commit is recognised', () => {
  const at = repo.replaceAll('\\', '/');
  const script = `$ErrorActionPreference="Stop"
$files=@('${at}/src/ink.gd','${at}/src/canvas.gd')
git -C '${at}' add -- $files
if ($LASTEXITCODE -ne 0) { exit 1 }
git -C '${at}' diff --cached --check -- $files
if ($LASTEXITCODE -ne 0) { exit 1 }
git -C '${at}' commit --only -m 'Add a brush' -m "Checked: grip.\`nChecked: fade." -- $files`;
  assert.equal(allowed(script, os.tmpdir()), true);
  assert.deepEqual(gitSteps(script)[2].args.slice(3, 7), ['--only', '-m', 'Add a brush', '-m']);
  assert.equal(gitSteps(script)[2].args[7], 'Checked: grip.\nChecked: fade.');
  // Codex reports it quoted for a POSIX shell.
  const line = `"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command '${script.replaceAll("'", `'"'"'`)}'`;
  assert.equal(powershellScript(line), script);
});

test('commits through a helper function or a success check are recognised, as Codex writes them', () => {
  const at = repo.replaceAll('\\', '/');
  const helper = `$repo='${at}'; $py='C:/py/python.exe'; Set-Location $repo; function Invoke-RepoGit {git -c safe.directory=${at} -C $repo @args}; `;
  const elsewhere = os.tmpdir();
  for (const script of [
    `git -c safe.directory=${at} -C ${at} add -- DESIGN.md; if ($LASTEXITCODE -eq 0) { git -c safe.directory=${at} -C ${at} commit -m "Describe it" -- DESIGN.md }`,
    `${helper}$files=@('a.gd','b.gd'); Invoke-RepoGit add -- $files; if ($LASTEXITCODE -eq 0) { Invoke-RepoGit commit -m "Don't clip the canvas." -- $files }`,
    `${helper}$files=@("a.gd"); Invoke-RepoGit diff --check -- $files; if ($LASTEXITCODE -ne 0) {exit 1}; Invoke-RepoGit add -- $files; if ($LASTEXITCODE -ne 0) {exit 1}; Invoke-RepoGit commit -m 'x' -- $files`,
  ]) assert.equal(allowed(script, elsewhere), true, script);

  for (const script of [
    `${helper}Invoke-RepoGit push`, `${helper}Invoke-RepoGit commit -m x; Invoke-RepoGit push`, `${helper}Invoke-RepoGit commit --amend -m x`,
    `${helper}Invoke-RepoGit commit -m x; Get-Date`, `${helper}Invoke-RepoGit commit -m x -- --amend`, `${helper}Invoke-Other commit -m x`,
    "function Get-X { git push @args }; Get-X origin; git commit -m x", 'function Get-X { calc @args }; Get-X; git commit -m x', 'function Get-X { git commit @args; calc }; Get-X -m x',
    'function Get-X { git -c core.hooksPath=src @args }; Get-X commit -m x', 'function git { calc @args }; git commit -m x', 'function Set-Location { git push @args }; Set-Location .; git commit -m x',
    "$a='commit'; function Get-X { git $a @args }; $a='push'; Get-X origin; git commit -m x",
    'if ($LASTEXITCODE -eq 0) { git commit -m x; calc }', 'if ($LASTEXITCODE -eq 0) { git push }; git commit -m x', 'if ($LASTEXITCODE -eq 0) { git commit -m x', 'if ($LASTEXITCODE -eq 0) { git commit -m x } else { calc }',
    "$a='push'; if ($?) { $a='status' }; git $a; git commit -m x", 'if ($?) { Set-Location ../other }; git commit -m x',
    'Set-Location ../other; git commit -m x', 'Set-Location C:/Windows; git commit -m x', 'git commit -m x }',
  ]) assert.equal(allowed(script), false, script);
  assert.equal(allowed('Set-Location missing; Set-Location ../garden; git commit -m x', other), false, 'PowerShell stays put when the folder is missing');
});

test('ordinary commits and merges are recognised', () => {
  for (const script of [
    'git commit -m x', "git add -A; git commit -am 'It''s done; really && truly | > $x'", 'git add src/a.txt && git commit -q -m "a b"',
    'git merge --no-ff sketch-pull', 'git -c safe.directory=* commit -m x'.replace('*', repo.replaceAll('\\', '/')), 'git status --short\ngit add -- src\nexit $LASTEXITCODE',
  ]) assert.equal(allowed(script), true, script);
});

test('anything else is asked', () => {
  for (const script of [
    'git push', 'git commit -m x; git push', 'git commit -m x && git push origin main', 'git status', 'git branch -D main', 'git reset --hard',
    'git commit --amend -m x', 'git commit --am -m x', 'git commit --no-verify -m x', 'git add -f .env', 'git merge --abort', 'git merge -s evil x',
    'git -c core.hooksPath=src commit -m x', 'git -c alias.commit=!calc commit -m x', 'git diff --output=C:/x; git commit -m x',
    'git commit -m x; calc', 'git commit -m x | calc', 'git commit -m x > C:/x', 'git commit -m x & calc', 'git commit -m x || calc', 'calc; git commit -m x',
    'git commit -m "$(calc)"', 'git commit -m $(calc)', 'git commit -m (calc)', 'git commit -m $unknown', 'git commit -m "$env:SECRET"', 'git commit -m x`\ncalc',
    '$env:GIT_DIR="x"; git commit -m x', "$PSNativeCommandArgumentPassing='Legacy'; git commit -m x", '$a = calc; git commit -m x', '$a="commit"; & git $a -m x',
    "$a='push'; git $a; git commit -m x", 'if (calc) { exit 1 }; git commit -m x', 'if ($LASTEXITCODE -ne 0) { calc }; git commit -m x',
    "git commit -m 'a\u2019; calc; git commit -m \u2018b'", "git commit -m 'a\" --amend \"b'", "git commit -m 'a", 'git commit -m x # hi', 'git commit --% -m x', 'git', '', 'gitk commit',
  ]) assert.equal(allowed(script), false, script);
});

test('another repo, a subfolder, a look-alike shell and a repo with hooks are asked', () => {
  assert.equal(allowed('git -C ../other commit -m x'), false);
  assert.equal(allowed('git commit -m x', other), false);
  assert.equal(allowed('git commit -m x', path.join(repo, 'src')), false, 'a folder inside could be a repo of its own');
  assert.equal(allowed('git -C .. commit -m x', path.join(repo, 'src')), true);
  assert.equal(powershellScript("C:/garden/pwsh.exe -Command 'git commit -m x'"), null);
  assert.equal(powershellScript(`"C:/Program Files/../garden/pwsh.exe" -Command 'git commit -m x'`), null);
  assert.equal(powershellScript("C:/Windows/Temp/pwsh.exe -Command 'git commit -m x'"), null, 'anyone can write there');
  assert.equal(powershellScript("C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -Command 'git status'"), 'git status');
  assert.equal(powershellScript("bash -lc 'git commit -m x'"), null);
  assert.equal(shellWords("a 'b"), null);

  const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\n');
  assert.equal(allowed('git commit -m x'), false);
  fs.rmSync(hook);
  fs.writeFileSync(path.join(repo, 'src', 'pre-commit'), '#!/bin/sh\n');
  execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', 'src']);
  assert.equal(allowed('git commit -m x'), false, 'hooks kept in the project count too');
  execFileSync('git', ['-C', repo, 'config', '--unset', 'core.hooksPath']);
  assert.equal(allowed('git commit -m x'), true);
});
