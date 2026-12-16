import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHardwareStatus, createDiskStatus, createLocalSampler } from '../server/hardware-status.js';

test('hardware status shares one local fetch, caps history, and preserves missing measurements', async () => {
  let now = 1_800_000_000_000;
  let calls = 0;
  let online = true;
  const latest = { t: now / 1000 - 3, cpu_pct: 0, ram_pct: 65.4, gpu_pct: null, vram_pct: 88, power_w: -10, temp_c: 27 };
  const status = createHardwareStatus({
    now: () => now,
    readDisks: async () => [{ drive: 'C:', total: 100, free: 40, used: 60 }],
    async readMonitor() {
      calls++;
      if (!online) throw new Error('offline');
      return {
        latest,
        series: Array.from({ length: 65 }, (_, index) => ({
          t: latest.t + (index - 64) * 60, cpu_pct: index, ram_pct: 110, gpu_pct: index % 2 ? 0 : null,
        })),
      };
    },
  });
  const [first, second] = await Promise.all([status(), status()]);
  assert.deepEqual(first, second);
  assert.equal(calls, 1);
  assert.deepEqual(first.latest, { at: latest.t * 1000, cpu: 0, ram: 65.4, gpu: null, vram: 88, power: null, temperature: 27 });
  assert.equal(first.history.length, 60);
  assert.deepEqual(first.history[0], { cpu: 5, ram: null, gpu: 0 });
  assert.equal(first.history.at(-1).gpu, null);
  assert.equal(first.fresh, true);
  assert.deepEqual(first.disks, [{ drive: 'C:', total: 100, free: 40, used: 60 }]);

  now += 4_000;
  await status();
  assert.equal(calls, 1);
  now += 26_000;
  assert.equal((await status()).fresh, false);
  assert.equal(calls, 2);
  online = false;
  now += 10_000;
  const offline = await status();
  assert.deepEqual(offline.latest, first.latest);
  assert.equal(offline.available, false);
  assert.equal(offline.fresh, false);
});

test('disk status reports each answering drive, skips missing or hung ones, and caches for a minute', async () => {
  let now = 0;
  let calls = 0;
  const drives = {
    'C:/': { bsize: 4096, blocks: 1000, bavail: 250 },
    'D:/': { bsize: 4096, blocks: 0, bavail: 0 },
  };
  const disks = createDiskStatus({
    roots: ['C:/', 'D:/', 'E:/', 'F:/'],
    now: () => now,
    timeoutMs: 20,
    async statfs(root) {
      calls++;
      if (root === 'F:/') return new Promise(() => {});
      if (!drives[root]) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return drives[root];
    },
  });
  const expected = [{ drive: 'C:', total: 4_096_000, free: 1_024_000, used: 75 }];
  assert.deepEqual(await disks(), expected);
  assert.equal(calls, 4);
  now += 59_000;
  assert.deepEqual(await disks(), expected);
  assert.equal(calls, 4);
  now += 2_000;
  await disks();
  assert.equal(calls, 8);
});

test('the built-in sampler reports CPU from the change in cpu times and RAM from free memory', async () => {
  let idle = 100, busy = 100, t = 1_800_000_000_000;
  const sample = createLocalSampler({
    cpus: () => [{ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }],
    totalmem: () => 1000, freemem: () => 250, now: () => t,
  });
  const first = await sample();
  assert.equal(first.latest.cpu_pct, null, 'no CPU reading until there are two samples');
  assert.equal(first.latest.ram_pct, 75);
  busy += 30; idle += 70; t += 10_000;
  const second = await sample();
  assert.ok(Math.abs(second.latest.cpu_pct - 30) < 1e-9);
  assert.equal(second.series.length, 1, 'history keeps one sample a minute');
  t += 60_000;
  assert.equal((await sample()).series.length, 2);
  t += 3_700_000;
  assert.equal((await sample()).series.length, 1, 'samples older than an hour are dropped');
});
