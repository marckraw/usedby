import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHub } from '../src/github.ts';

test('a broken token is refused at once, without being shown', () => {
  for (const token of ['ghp_SECRET\nX', 'ghp_SECRET X', 'ghp_SECRET\u00E9', '  ']) {
    assert.throws(
      () => createGitHub(token, 'http://127.0.0.1:1'),
      (error: Error) => /copy it again/.test(error.message) && !error.message.includes('SECRET'),
    );
  }
});

test('space around a token is not a problem', () => {
  assert.doesNotThrow(() => createGitHub(' ghp_good\n', 'http://127.0.0.1:1'));
});
