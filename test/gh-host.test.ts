import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findToken } from '../src/github.ts';
import { useFakeGh } from './fake-gh.ts';

test("only github.com's token is asked for, not another server's", async (t) => {
  await useFakeGh(
    t,
    '[ "$3 $4" = "--hostname github.com" ] && echo github-token || echo company-token',
  );
  assert.equal(await findToken(), 'github-token');
});

test('signed in to another server only is not signed in', async (t) => {
  await useFakeGh(t, '[ "$3 $4" = "--hostname github.com" ] && exit 1; echo company-token');
  await assert.rejects(findToken(), /no GitHub token/);
});
