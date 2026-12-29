import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPage } from '../web/src/navigation.js';

const config = { projects: [{ id: 'demo' }] };
const open = (search) => readPage(search, config).threadOpen;

test('replies open with a linked chat and stay out of the way otherwise', () => {
  assert.equal(open('?view=sketch&session=a'), true);
  assert.equal(open('?view=sketch&session=a&replies=0'), false);
  assert.equal(open('?view=sketch'), false);
  assert.equal(open('?view=models&session=a'), false);
  assert.equal(open('?view=models&session=a&replies=1'), true);
});
