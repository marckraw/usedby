import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Index } from '../src/index-file.ts';

test('a crash exits with 2: 1 means that no repository uses the project', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'usedby-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const index: Index = {
    definitions: '',
    login: 'ada',
    repos: [],
    schema: 1,
    syncedAt: '2026-12-14T12:00:00Z',
    unread: [],
  };
  await mkdir(join(home, 'usedby'));
  await writeFile(join(home, 'usedby', 'index.json'), JSON.stringify(index));

  const run = (...options: Array<string>) =>
    spawnSync(process.execPath, [...options, join(import.meta.dirname, '../src/cli.ts'), 'zod'], {
      encoding: 'utf8',
      env: { XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home },
    });
  assert.equal(run().status, 1);

  const broken =
    'data:text/javascript,Array.prototype.toSorted = () => { throw new TypeError("boom"); }';
  const crash = run('--import', broken);
  assert.equal(crash.status, 2);
  assert.match(crash.stderr, /unexpected error.*issues[\s\S]*boom/);
});
