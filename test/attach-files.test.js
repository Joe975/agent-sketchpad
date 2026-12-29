import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addFiles, cameraFiles, menuPosition, packFiles, pastedFiles, pasteHasText, MAX_FILES, MAX_BYTES, STREAM_BYTES } from '../web/src/attach-files.js';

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

test('adding files keeps videos, and says which files it left out', () => {
  const small = (name) => ({ name, size: 1 });
  const video = { name: 'clip.mp4', size: 400 * 1024 * 1024 };
  assert.deepEqual(addFiles([small('a')], [video]), { files: [small('a'), video], problem: '' });
  const big = addFiles([small('a')], [small('b'), { name: 'big.mp4', size: MAX_BYTES }]);
  assert.deepEqual(big.files.map((f) => f.name), ['a', 'b']);
  assert.match(big.problem, /2 GB: big\.mp4/);
  const many = addFiles([], Array.from({ length: MAX_FILES + 3 }, (_, i) => small(String(i))));
  assert.equal(many.files.length, MAX_FILES);
  assert.match(many.problem, /Only 8 files/);
});

test('large files upload first and small ones travel in the message', async () => {
  const seen = [];
  const files = [{ name: 'a.mp4', size: STREAM_BYTES * 3 }, { name: 'note.txt', size: STREAM_BYTES }, { name: 'b.mp4', size: STREAM_BYTES + 1 }];
  const packed = await packFiles(files, {
    read: async (file) => `data:${file.name}`,
    upload: async (file, progress) => { progress(0.5); progress(1); return { upload: `id-${file.name}` }; },
    onProgress: (part) => seen.push(part),
  });
  assert.deepEqual(packed, [{ name: 'a.mp4', upload: 'id-a.mp4' }, { name: 'note.txt', data: 'data:note.txt' }, { name: 'b.mp4', upload: 'id-b.mp4' }]);
  assert.equal(seen[0], 0);
  assert.equal(seen.at(-1), 1);
  assert.deepEqual(seen, [...seen].sort((x, y) => x - y), 'progress never goes backwards');
});

test('camera snaps that share a name become distinct', () => {
  const snap = [{ name: 'image.jpg', type: 'image/jpeg', size: 10 }];
  assert.deepEqual(cameraFiles(snap, 1000, rename), [{ name: 'photo-1000.jpg', type: 'image/jpeg', size: 10 }]);
  assert.equal(cameraFiles(snap, 2000, rename)[0].name, 'photo-2000.jpg');
});

test('the photo menu opens toward the roomier side and stays on screen', () => {
  const menu = { width: 200, height: 130 }, viewport = { width: 390, height: 800 };
  assert.deepEqual(menuPosition({ left: 80, top: 740, bottom: 784 }, menu, viewport), { left: 80, top: 602 });
  assert.deepEqual(menuPosition({ left: 340, top: 10, bottom: 50 }, menu, viewport), { left: 182, top: 58 });
});
