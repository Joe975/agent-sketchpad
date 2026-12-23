import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { once } from 'node:events';
import WebSocket from 'ws';
import { tabletFixture } from './helpers/tablet-fixture.js';

test('only the pinned tablet can view projects and submit updates over HTTPS and WSS', async (t) => {
  const webDist = fs.mkdtempSync(path.join(os.tmpdir(), 'sketchpad-dist-'));
  t.after(() => fs.rmSync(webDist, { recursive: true, force: true }));
  fs.mkdirSync(path.join(webDist, 'assets'));
  fs.writeFileSync(path.join(webDist, 'index.html'), '<title>Sketchpad</title>');
  fs.writeFileSync(path.join(webDist, 'assets', 'index-abc123.js'), 'export {};');
  const ctx = await tabletFixture(t, {
    webDist,
    hardwareStatus: async () => ({ latest: { cpu: 12, ram: 64, gpu: 0 }, history: [], available: true, fresh: true }),
    subscriptionUsage: async () => [{ id: 'claude', windows: [] }],
    workspaceLeases: async ({ action, minutes } = {}) => {
      if (action === 'extend') throw new Error('already ended');
      return { action, minutes };
    },
  });
  const ca = fs.readFileSync(ctx.file('ca.pem'));
  const identity = (name) => ({
    cert: fs.readFileSync(ctx.file(`${name}.pem`)),
    key: fs.readFileSync(ctx.file(`${name}.key`)),
  });
  const tablet = identity('tablet');
  const other = identity('other');
  const request = (route, { credentials = tablet, method = 'GET', headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const checkHost = (_hostname, cert) => checkServerIdentity('127.0.0.1', cert);
      const req = https.request(ctx.origin + route, { ca, ...credentials, method, headers, agent: false, checkServerIdentity: checkHost }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        res.on('error', reject);
      });
      req.on('error', reject).end(body);
    });
  const copied = { cookie: 'sp_auth=copied', authorization: 'Bearer copied', 'x-client-cert': 'forged' };
  await assert.rejects(request('/api/config', { credentials: null, headers: copied }));
  assert.equal((await request('/api/config', { credentials: other, headers: copied })).status, 403);
  assert.equal((await request('/api/config', { headers: { host: 'wrong.test' } })).status, 403);
  assert.equal((await request('/api/hardware', { credentials: other, headers: copied })).status, 403);
  assert.deepEqual(JSON.parse((await request('/api/hardware')).text).latest, { cpu: 12, ram: 64, gpu: 0 });
  assert.equal((await request('/api/subscription-usage', { credentials: other, headers: copied })).status, 403);
  const quotas = await request('/api/subscription-usage');
  assert.equal(quotas.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(quotas.text), [{ id: 'claude', windows: [] }]);
  const config = await request('/api/config');
  assert.equal(JSON.parse(config.text).projectControl, true);
  assert.equal(JSON.parse(config.text).subscriptionUsageRefresh, false, 'no refresh command, so no Update button');
  assert.equal((await request('/api/subscription-usage/refresh', { method: 'POST', headers: { origin: ctx.origin } })).status, 404);
  assert.equal(config.headers['cache-control'], 'no-store');
  assert.equal((await request('/')).headers['cache-control'], 'no-store', 'a new build is picked up on the next open');
  assert.match((await request('/assets/index-abc123.js')).headers['cache-control'], /immutable/);
  assert.equal((await request('/assets/index-old.js')).status, 404);
  assert.equal((await request('/api/pair', { method: 'POST', headers: { origin: ctx.origin } })).status, 404);
  assert.equal((await request('/internal/approval', { method: 'POST', headers: { origin: ctx.origin } })).status, 404);
  const internal = `http://127.0.0.1:${ctx.approvalServer.address().port}`;
  assert.equal((await fetch(`${internal}/api/config`)).status, 404);

  fs.mkdirSync(path.join(ctx.project, 'PROGRESS.md'));
  fs.writeFileSync(path.join(ctx.project, 'README.md'), 'a'.repeat(130 * 1024));
  const result = await request('/api/projects/demo');
  assert.equal(result.status, 200);
  const { documents, commits } = JSON.parse(result.text);
  assert.deepEqual(documents.map((doc) => doc.name), ['STATUS.md', 'TODO.md', 'README.md']);
  assert.match(documents[0].text, /Bench test passed/);
  assert.equal(documents[2].text.length, 128 * 1024);
  assert.equal(documents[2].truncated, true);
  assert.equal(commits[0].subject, 'Record the bench test');
  assert.equal((await request('/api/projects/scratch')).status, 404);
  assert.equal((await request('/api/projects/unknown')).status, 404);

  const socketUrl = ctx.origin.replace('https:', 'wss:') + '/ws';
  for (const [credentials, origin] of [[null, ctx.origin], [other, ctx.origin], [tablet, 'https://wrong.test']]) {
    const denied = new WebSocket(socketUrl, { ca, ...credentials, origin, headers: copied });
    await assert.rejects(once(denied, 'open'));
  }
  const ws = new WebSocket(socketUrl, { ca, ...tablet, origin: ctx.origin });
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const update = (origin, options = {}) => request('/api/projects/demo/updates', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ agent: 'echo', text: 'Update the prototype notes', ...options }),
  });
  assert.equal((await update('https://wrong.test')).status, 403);
  assert.equal((await update(ctx.origin, { agent: 'constructor' })).status, 400);
  for (const [options, message] of [
    [{ model: 'missing' }, 'Model "missing" is not available'],
    [{ model: 'echo-small', effort: 'max' }, 'Effort "max" is not available for Echo small'],
    [{ effort: [] }, 'Model and effort must be strings'],
  ]) {
    const invalid = await update(ctx.origin, options);
    assert.equal(invalid.status, 400);
    assert.equal(JSON.parse(invalid.text).error, message);
  }
  assert.deepEqual(ctx.store.listSessions(), []);
  const submitted = await update(ctx.origin, { model: 'echo-small', effort: 'high' });
  assert.equal(submitted.status, 201);
  const { sessionId } = JSON.parse(submitted.text);
  await ctx.runs.idle(sessionId);
  const saved = ctx.store.getSession(sessionId);
  assert.equal(saved.projectId, 'demo');
  const { model, effort, text } = saved.turns.at(-1);
  assert.deepEqual({ model, effort, text }, {
    model: 'echo-small', effort: 'high', text: 'Echo: Update the prototype notes {echo-small high}',
  });

  // A new project chat can start with a pasted or attached image and no text.
  const png = `data:image/png;base64,${Buffer.from('fake png').toString('base64')}`;
  assert.equal((await update(ctx.origin, { text: '' })).status, 400);
  const withImage = await update(ctx.origin, { text: '', attachments: [{ name: 'pasted-1.png', data: png }] });
  assert.equal(withImage.status, 201);
  const imageSession = JSON.parse(withImage.text).sessionId;
  await ctx.runs.idle(imageSession);
  const started = ctx.store.getSession(imageSession);
  assert.equal(started.title, 'pasted-1.png');
  assert.deepEqual(started.turns[0].files.map((file) => file.name), ['pasted-1.png']);

  // Repeat: the first chat starts at once and the repeat is listed for the project until stopped.
  const post = (route, body) => request(route, {
    method: 'POST', headers: { origin: ctx.origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const repeatBody = { agent: 'echo', text: 'Keep porting', everyMinutes: 30, until: Date.now() + 3_600_000 };
  assert.equal((await post('/api/projects/demo/repeats', { ...repeatBody, everyMinutes: 1 })).status, 400);
  const created = await post('/api/projects/demo/repeats', repeatBody);
  assert.equal(created.status, 201);
  const { repeat, sessionId: firstRun } = JSON.parse(created.text);
  await ctx.runs.idle(firstRun);
  const firstChat = ctx.store.getSession(firstRun);
  assert.equal(firstChat.title, 'Keep porting (run 1)');
  assert.deepEqual(firstChat.turns[0].repeat, { id: repeat.id, run: 1 });
  assert.equal(JSON.parse((await request('/api/projects/demo/repeats')).text)[0].id, repeat.id);
  assert.equal(JSON.parse((await post(`/api/repeats/${repeat.id}/stop`, {})).text).endReason, 'stopped');
  assert.equal((await post('/api/repeats/missing/stop', {})).status, 404);

  // Scheduled tasks: the explorer plans at once, and the run gets the plan and the user's answers.
  const send = async (method, route, body) => {
    const response = await request(route, { method, headers: { origin: ctx.origin, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    return { status: response.status, body: response.text ? JSON.parse(response.text) : null };
  };
  const task = { agent: 'echo', text: 'Tidy the notes', when: { type: 'recurring', time: '06:00', days: [1] } };
  assert.equal((await send('POST', '/api/projects/demo/schedules', { ...task, when: { type: 'once', at: 1 } })).status, 400);
  assert.equal((await send('POST', '/api/projects/demo/schedules', { ...task, agent: 'nobody' })).status, 400);
  const booked = await send('POST', '/api/projects/demo/schedules', task);
  assert.equal(booked.status, 201);
  const route = `/api/schedules/${booked.body.id}`;
  await ctx.runs.idle(booked.body.plan.sessionId);
  const [listed] = JSON.parse((await request('/api/schedules')).text);
  assert.equal(listed.plan.status, 'ready');
  assert.match(ctx.store.getSession(listed.plan.sessionId).turns.at(-1).text, /\*\*Plan\*\*/);
  const [question] = listed.plan.questions;
  assert.equal((await send('PATCH', `${route}/plan`, { answers: { [question.id]: 'The bench notes' } })).body.plan.questions[0].answer, 'The bench notes');
  assert.equal((await send('PATCH', route, { effort: 'max' })).status, 400);
  const ran = await send('POST', `${route}/run`);
  const runId = ran.body.runs[0].sessionId;
  await ctx.runs.idle(runId);
  assert.deepEqual(ctx.store.getSession(runId).turns[0].schedule, { id: booked.body.id, role: 'run' });
  assert.match((await send('GET', '/api/schedules')).body[0].lastRun.text, /^Echo: Tidy the notes/);
  assert.equal((await request(route, { method: 'DELETE', headers: { origin: ctx.origin } })).status, 204);
  assert.equal((await send('POST', `${route}/run`)).status, 404);
});

test('tablet and phone can be removed independently while unlisted siblings stay denied', async t => {
  for (const devices of [['tablet', 'phone'], ['tablet'], ['phone']]) {
    const { file, origin } = await tabletFixture(t, { devices });
    for (const name of ['tablet', 'phone', 'other']) {
      const response = await new Promise((resolve, reject) => {
        https.get(origin + '/api/config', {
          ca: fs.readFileSync(file('ca.pem')), agent: false,
          cert: fs.readFileSync(file(name + '.pem')), key: fs.readFileSync(file(name + '.key')),
        }, resolve).on('error', reject);
      });
      response.resume();
      assert.equal(response.statusCode, devices.includes(name) ? 200 : 403, name);
    }
  }
});

test('certificate mode offers Always allow in a project, and the saved rule answers the next run', async (t) => {
  const ctx = await tabletFixture(t);
  const asked = [];
  ctx.approvals.on('request', (approval) => asked.push(approval));
  const run = async (text) => {
    const session = ctx.store.createSession({ title: text, projectId: 'demo', agent: 'echo' });
    ctx.runs.submit(session.id, { text });
    return session;
  };
  const first = await run('first [approval]');
  while (!asked.length) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(asked[0].always, 'this exact command');
  ctx.approvals.resolve(asked[0].id, true, '', { always: true });
  await ctx.runs.idle(first.id);
  assert.equal(ctx.approvals.listRules().length, 1);
  const second = await run('second [approval]');
  await ctx.runs.idle(second.id);
  assert.match(ctx.store.getSession(second.id).turns.at(-1).text, /^Echo \(approved\)/);
  assert.equal(asked.length, 1, 'no prompt the second time');

  const scratch = ctx.store.createSession({ title: 'scratch', projectId: 'scratch', agent: 'echo' });
  ctx.runs.submit(scratch.id, { text: 'scratch [approval]' });
  while (asked.length < 2) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(asked[1].always, null, 'scratch has no project page to remove rules on');
  ctx.approvals.resolve(asked[1].id, true);
  await ctx.runs.idle(scratch.id);
});
