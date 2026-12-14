import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { findToken } from '../src/github.ts';

test("only github.com's token is asked for, not another server's", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'usedby-'));
  const before = { ...process.env };
  t.after(async () => {
    process.env = before;
    await rm(folder, { force: true, recursive: true });
  });
  // As gh does when it is signed in to a company server only.
  await writeFile(
    join(folder, 'gh'),
    '#!/bin/sh\n[ "$3 $4" = "--hostname github.com" ] && exit 1\necho company-token\n',
    { mode: 0o755 },
  );
  process.env = { PATH: `${folder}${delimiter}${before['PATH']}` };
  await assert.rejects(findToken(), /no GitHub token/);
});
