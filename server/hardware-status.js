import fs from 'node:fs';

import os from 'node:os';

const CACHE_MS = 8_000;
const MAX_AGE_MS = 30_000;
const HISTORY_SECONDS = 60 * 60;

function metric(value, max) {
  return Number.isFinite(value) && value >= 0 && value <= max ? value : null;
}

function utilization(row) {
  return {
    cpu: metric(row.cpu_pct, 100),
    ram: metric(row.ram_pct, 100),
    gpu: metric(row.gpu_pct, 100),
  };
}

function readPayload(payload, now) {
  const nowSeconds = now / 1000;
  const row = payload?.latest;
  const latest = Number.isFinite(row?.t) && row.t > 0 && row.t <= nowSeconds + 5 ? {
    at: row.t * 1000,
    ...utilization(row),
    vram: metric(row.vram_pct, 100),
    power: metric(row.power_w, 10_000),
    temperature: metric(row.temp_c, 150),
  } : null;
  const history = Array.isArray(payload?.series) ? payload.series.filter((point) =>
    Number.isFinite(point?.t) && point.t > nowSeconds - HISTORY_SECONDS && point.t <= nowSeconds,
  ).slice(-60).map(utilization) : [];
  return { latest, history };
}

const DISK_CACHE_MS = 60_000;
const DRIVE_ROOTS = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:/`);

/** Space on each drive that answers within the timeout; missing and empty drives are skipped. */
export function createDiskStatus({ statfs = fs.promises.statfs, roots = DRIVE_ROOTS, now = Date.now, timeoutMs = 2000 } = {}) {
  let disks = [];
  let expiresAt = 0;
  let pending;
  const read = async (root) => {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
    try {
      const stats = await Promise.race([statfs(root), timeout]);
      const total = stats.blocks * stats.bsize;
      const free = stats.bavail * stats.bsize;
      if (!(total > 0) || !(free >= 0) || free > total) return null;
      return { drive: root.slice(0, 2), total, free, used: Math.round(((total - free) / total) * 1000) / 10 };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  return async () => {
    if (now() >= expiresAt) {
      pending ??= Promise.all(roots.map(read)).then((list) => {
        disks = list.filter(Boolean);
        expiresAt = now() + DISK_CACHE_MS;
      }).finally(() => { pending = null; });
      await pending;
    }
    return disks;
  };
}

/** CPU and RAM from Node's os module, shaped like a monitor payload. Keeps one sample a minute for an hour. */
export function createLocalSampler({ cpus = os.cpus, totalmem = os.totalmem, freemem = os.freemem, now = Date.now } = {}) {
  const series = [];
  let previous = null;
  const times = () => cpus().reduce((sum, cpu) => {
    const t = cpu.times;
    sum.idle += t.idle; sum.total += t.user + t.nice + t.sys + t.idle + t.irq;
    return sum;
  }, { idle: 0, total: 0 });
  return async () => {
    const current = times();
    const busy = previous && current.total > previous.total
      ? 100 * (1 - (current.idle - previous.idle) / (current.total - previous.total)) : null;
    previous = current;
    const total = totalmem();
    const row = { t: now() / 1000, cpu_pct: busy, ram_pct: total > 0 ? 100 * (1 - freemem() / total) : null };
    if (!series.length || row.t - series.at(-1).t >= 60) series.push(row);
    while (series.length && series[0].t < row.t - HISTORY_SECONDS) series.shift();
    return { latest: row, series: [...series] };
  };
}

const monitorFetch = (url) => async () => {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2500) });
  if (!response.ok) throw new Error('Hardware monitor unavailable');
  return response.json();
};

/** Read the configured monitor (or the built-in sampler), retaining the last reading if it goes offline. */
export function createHardwareStatus({ monitorUrl = null, readMonitor = monitorUrl ? monitorFetch(monitorUrl) : createLocalSampler(), now = Date.now, readDisks = createDiskStatus() } = {}) {
  let reading = { latest: null, history: [] };
  let available = false;
  let expiresAt = 0;
  let pending;

  async function refresh() {
    try {
      reading = readPayload(await readMonitor(), now());
      available = true;
    } catch {
      available = false;
    } finally {
      expiresAt = now() + CACHE_MS;
    }
  }

  return async () => {
    if (now() >= expiresAt) {
      pending ??= refresh().finally(() => { pending = null; });
      await pending;
    }
    const age = now() - (reading.latest?.at ?? 0);
    const disks = await readDisks().catch(() => []);
    return { ...reading, disks, available, fresh: available && Boolean(reading.latest) && age >= -5_000 && age <= MAX_AGE_MS };
  };
}
