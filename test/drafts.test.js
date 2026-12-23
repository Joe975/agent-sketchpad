import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDraft, writeDraft } from '../web/src/drafts.js';

function fakeStorage(initial = null) {
  let value = initial;
  return { getItem: () => value, setItem: (_key, next) => { value = next; } };
}

test('drafts are kept per box, cleared when empty, and the oldest go first', () => {
  const storage = fakeStorage();
  assert.equal(readDraft('reply:a', storage), '');
  writeDraft('reply:a', 'one', storage);
  writeDraft('project:b', 'two', storage);
  assert.equal(readDraft('reply:a', storage), 'one');
  writeDraft('reply:a', '', storage);
  assert.equal(readDraft('reply:a', storage), '');
  for (let i = 0; i < 40; i += 1) writeDraft(`reply:${i}`, 'x', storage);
  assert.equal(readDraft('project:b', storage), '');
  assert.equal(readDraft('reply:0', storage), 'x');
});

test('drafts cope with damaged or blocked storage', () => {
  assert.equal(readDraft('a', fakeStorage('not json')), '');
  assert.equal(readDraft('a', fakeStorage('[1]')), '');
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  writeDraft('a', 'text', blocked);
  assert.equal(readDraft('a', blocked), '');
});
