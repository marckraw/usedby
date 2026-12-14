import assert from 'node:assert/strict';
import { test } from 'node:test';
import { printable, printableJson } from '../src/format.ts';

// A one-character terminal command, a direction switch, a line separator and an invisible tag.
const TRICKS = '\u009B31m \u202E \u2028 \u2029 \u{E0041}';

test('text: nothing that moves or hides other text gets through', () => {
  assert.equal(printable(TRICKS), '?31m ? ? ? ?');
  assert.equal(printable('zażółć 日本 🎉'), 'zażółć 日本 🎉');
});

test('JSON: the same value, with such characters written as escapes', () => {
  const value = { name: `${TRICKS} zażółć 🎉` };
  const json = printableJson(value);
  assert.deepEqual(JSON.parse(json), value);
  assert.doesNotMatch(json, /[\u007F-\u009F\p{Cf}\p{Zl}\p{Zp}]/u);
  assert.match(json, /zażółć 🎉/);
});
