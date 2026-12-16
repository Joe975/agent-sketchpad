import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGithubRemote, linksFor } from '../server/project-view.js';

test('GitHub remotes parse; other remotes give no links', () => {
  const expected = { owner: 'example-user', repo: 'my-app' };
  assert.deepEqual(parseGithubRemote('https://github.com/example-user/my-app.git'), expected);
  assert.deepEqual(parseGithubRemote('git@github.com:example-user/my-app.git'), expected);
  assert.deepEqual(parseGithubRemote('https://github.com/example-user/my-app'), expected);
  assert.equal(parseGithubRemote('DISABLED-private-research-use-publication-copy'), null);
  assert.equal(parseGithubRemote('https://example.com/a/b.git'), null);
  assert.equal(parseGithubRemote(''), null);
});

test('links: repository first, then Pages site and a distinct homepage', () => {
  const repo = { owner: 'example-user', repo: 'my-app' };
  assert.deepEqual(linksFor(repo, null).map((l) => l.label), ['Repository']);
  const links = linksFor(repo, { has_pages: true, homepage: 'https://myapp.example/' });
  assert.deepEqual(links.map((l) => l.url), [
    'https://github.com/example-user/my-app', 'https://example-user.github.io/my-app/', 'https://myapp.example/']);
  assert.equal(linksFor(repo, { homepage: 'javascript:alert(1)' }).length, 1);
  assert.equal(linksFor({ owner: 'example-user', repo: 'example-user.github.io' }, { has_pages: true })[1].url, 'https://example-user.github.io/');
});
