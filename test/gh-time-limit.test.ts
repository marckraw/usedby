import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findToken } from '../src/github.ts';
import { useFakeGh } from './fake-gh.ts';

test('a GitHub CLI that hangs is given up on', { timeout: 10_000 }, async (t) => {
  await useFakeGh(t, 'exec sleep 8');
  await assert.rejects(findToken(200), /gave no token within 0.2 seconds/);
});
