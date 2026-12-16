import crypto from 'node:crypto';

/** Time-sortable id: base36 millis + random suffix. Safe for file names. */
export function newId() {
  return Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
}

export const ID_RE = /^[a-z0-9-]{1,64}$/;
export const FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/;

export function isSafeId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

export function isSafeFileName(name) {
  return typeof name === 'string' && FILE_RE.test(name) && !name.includes('..');
}
