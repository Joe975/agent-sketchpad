import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addFiles, pastedFiles, pasteHasText, MAX_FILES, MAX_BYTES } from '../web/src/attach-files.js';

const rename = (file, name) => ({ ...file, name });

test('pasted images get distinct names and keep their type', () => {
  const clip = { files: [{ name: 'image.png', type: 'image/png', size: 10 }] };
  assert.deepEqual(pastedFiles(clip, 1000, rename).map((f) => f.name), ['pasted-1000.png']);
  const two = { files: [{ name: 'image.png', type: 'image/png' }, { name: '', type: 'image/jpeg' }] };
  assert.deepEqual(pastedFiles(two, 5, rename).map((f) => f.name), ['pasted-5-1.png', 'pasted-5-2.jpg']);
  assert.equal(pastedFiles(two, 5, rename)[1].type, 'image/jpeg');
});

test('a text-only paste yields no files', () => {
  assert.deepEqual(pastedFiles({ files: [], getData: () => 'hello' }, 1, rename), []);
  assert.deepEqual(pastedFiles(null, 1, rename), []);
  assert.equal(pasteHasText({ getData: () => 'hello' }), true);
  assert.equal(pasteHasText({ getData: () => '' }), false);
});

test('adding files drops oversized ones and caps the list', () => {
  const small = (name) => ({ name, size: 1 });
  assert.deepEqual(addFiles([small('a')], [small('b'), { name: 'big', size: MAX_BYTES + 1 }]).map((f) => f.name), ['a', 'b']);
  const many = Array.from({ length: MAX_FILES + 3 }, (_, i) => small(String(i)));
  assert.equal(addFiles([], many).length, MAX_FILES);
});
