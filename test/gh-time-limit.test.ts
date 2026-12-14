import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { findToken } from '../src/github.ts';

test('a GitHub CLI that hangs is given up on', { timeout: 10_000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'usedby-'));
  const before = { ...process.env };
  t.after(async () => {
    process.env = before;
    await rm(folder, { force: true, recursive: true });
  });
  await writeFile(join(folder, 'gh'), '#!/bin/sh\nexec sleep 8\n', { mode: 0o755 });
  process.env = { PATH: `${folder}${delimiter}${before['PATH']}` };
  await assert.rejects(findToken(200), /gave no token within 0.2 seconds/);
});
