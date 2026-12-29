import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt } from '../server/agents/prompt.js';

test('prompts name the configured user and fall back to "The user"', () => {
  const plain = buildPrompt({ text: 'Fix it', outboxDir: 'out' });
  assert.match(plain, /^\[Sketchpad\] The user sent this from their tablet sketchpad\./);
  assert.match(plain, /- The user reads your reply on a tablet\./);
  const named = buildPrompt({ text: 'Fix it', outboxDir: 'out', userName: 'Sam', goal: true });
  assert.match(named, /^\[Sketchpad\] Sam sent this/);
  assert.match(named, /Sam set a goal with \/goal in their message/);
  assert.doesNotMatch(named, /\b(his|him)\b/);
  const review = buildPrompt({ text: 'Fix it', outboxDir: 'out', userName: 'Sam', videoReviewPath: 'review.json' });
  assert.match(review, /Sam is reviewing a video\. Read their notes at review\.json/);
});
