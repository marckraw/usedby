import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Index } from '../src/index-file.ts';
import { writeIndex } from '../src/index-file.ts';

const INDEX: Index = {
  definitions: '',
  login: 'ada',
  repos: [],
  schema: 1,
  syncedAt: '2026-12-14T12:00:00Z',
  unread: [],
};

const makeHome = async (t: TestContext) => {
  const home = await mkdtemp(join(tmpdir(), 'usedby-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  return home;
};

test('only the owner can look into the cache folder, also one made by an earlier version', async (t) => {
  const folder = join(await makeHome(t), 'usedby');
  await mkdir(folder, { mode: 0o755 });
  await writeIndex(INDEX, join(folder, 'index.json'));
  assert.equal((await stat(folder)).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(folder), ['index.json']);
});

test('a write that fails leaves no copy behind', async (t) => {
  const folder = join(await makeHome(t), 'usedby');
  await mkdir(join(folder, 'index.json', 'in-the-way'), { recursive: true });
  await assert.rejects(writeIndex(INDEX, join(folder, 'index.json')), /cannot write/);
  assert.deepEqual(await readdir(folder), ['index.json']);
});
