import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const ttl = 600_000;
function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw Error('Expected 1–200 characters');
  return value.trim();
}

// All clients share one small local ledger. Lock before reading, including expiry.
export function openLeases({ dataDir, leases }, clock = Date.now) {
  if (!leases) throw Error('Enable leases in sketchpad.config.json first');
  const resources = new Map(Object.entries(leases));
  if (!resources.size || [...resources].some(([name, flag]) => label(name) !== name || typeof flag !== 'boolean')) {
    throw Error('Map each lease resource to true (interruptible) or false');
  }
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'leases.sqlite'));
  db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, body TEXT)');
  const read = db.prepare('SELECT body FROM ledger WHERE id=1');
  const save = db.prepare('INSERT OR REPLACE INTO ledger VALUES(1, ?)');
  function transact(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = clock();
      const state = JSON.parse(read.get()?.body ?? '{"leases":[],"claim":null}');
      state.leases = state.leases.filter(item => item.expires > now);
      if (state.claim?.until && state.claim.until <= now) state.claim = null;
      const result = fn(state, now);
      const body = JSON.stringify(state);
      if (body !== read.get()?.body) save.run(body);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const visible = ({ token, ...item }) => item;
  function view(state, now) {
    return { available: true, checkedAt: now, resources: Object.fromEntries(resources),
      leases: state.leases.map(visible), claim: state.claim };
  }
  return {
    close: () => db.close(),
    status: () => transact(view),
    acquire(resource, owner, task) {
      if (!resources.has(resource)) throw Error('Unknown resource. Check status for configured names.');
      return transact((state, now) => {
        const interruptible = resources.get(resource);
        if (interruptible && state.claim) return { busy: 'PC claimed' };
        if (state.leases.some(item => item.resource === resource)) return { busy: 'Resource in use' };
        const item = { id: randomUUID(), token: randomUUID(), resource, interruptible,
          owner: label(owner), task: label(task), since: now, heartbeat: now, expires: now + ttl };
        state.leases.push(item);
        return item;
      });
    },
    heartbeat(token) {
      return transact((state, now) => {
        const item = state.leases.find(item => item.token === token);
        if (!item) return { stop: true };
        item.heartbeat = now;
        item.expires = now + ttl;
        return { stop: false, expires: item.expires };
      });
    },
    release(token) {
      return transact(state => {
        const index = state.leases.findIndex(item => item.token === token);
        if (index < 0) return { released: false };
        state.leases.splice(index, 1);
        return { released: true };
      });
    },
    control(action, { minutes = null, ids, claimId } = {}) {
      return transact((state, now) => {
        if (minutes !== null && ![60, 120, 240].includes(minutes)) throw Error('Invalid duration');
        if (action === 'claim') {
          const interrupted = state.leases.filter(item => item.interruptible).map(visible);
          if (state.claim || !Array.isArray(ids) || interrupted.some(item => !ids.includes(item.id))) {
            throw Error('Jobs changed. Check the refreshed list and try again.');
          }
          state.leases = state.leases.filter(item => !item.interruptible);
          state.claim = { id: randomUUID(), since: now, until: minutes && now + minutes * 60_000, interrupted };
        } else if (!state.claim || state.claim.id !== claimId) throw Error('Claim changed or expired');
        else if (action === 'extend' && state.claim.until && minutes === 60) state.claim.until += 3600_000;
        else if (action === 'release') state.claim = null;
        else throw Error('Invalid claim action');
        return view(state, now);
      });
    },
  };
}
