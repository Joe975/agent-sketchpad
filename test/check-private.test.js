// check-private: generic examples
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GENERIC_RULES, personalRules, scanText } from '../scripts/check-private.mjs';

test('generic rules flag real emails, LAN addresses and user folders but allow documentation examples', () => {
  const text = [
    'mail someone@gmail.com',
    'ok 123+someone@users.noreply.github.com and sam@example.com and pnpm@11.25.0',
    'open https://192.168.4.7:8830',
    'ok https://192.168.1.50:8830 or http://192.168.1.x:8830 or 127.0.0.1',
    'see C:/Users/alex/project and C:\\Users\\alex\\x',
    'ok C:/Users/sam/source/repos',
  ].join('\n');
  const hits = scanText(text, GENERIC_RULES);
  assert.deepEqual(hits.map((h) => [h.line, h.rule]), [
    [1, 'email address'], [3, 'private IP address'], [5, 'Windows user folder'], [5, 'Windows user folder'],
  ]);
});

test('personal patterns come from a file, ignore comments and match case-insensitively', () => {
  const rules = personalRules('# my machine\nMYDESK\n\nsecret-project\n');
  assert.equal(rules.length, 2);
  assert.deepEqual(scanText('Runs on mydesk\nnothing here\nthe Secret-Project repo', rules).map((h) => h.line), [1, 3]);
});
