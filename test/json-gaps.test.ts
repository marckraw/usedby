import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { z } from 'zod';
import { writeIndex } from '../src/index-file.ts';
import type { Index } from '../src/index-file.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');

const gapSchema = z.object({ name: z.string(), reason: z.string() });
const answerSchema = z.object({
  complete: z.boolean(),
  login: z.string(),
  partial: z.array(z.object({ name: z.string(), warnings: z.array(z.string()) })),
  unread: z.array(gapSchema),
});

const repo = (name: string, warnings: Array<string>) => ({
  archived: false,
  branch: 'main',
  fork: false,
  id: name,
  name,
  npm: [{ path: 'package.json', ranges: { zod: '1' } }],
  private: true,
  pushedAt: null,
  uses: [],
  warnings,
});

test('JSON says whether the answer is complete, and what is missing', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'usedby-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  const index: Index = {
    definitions: '',
    login: 'ada',
    repos: [
      repo('ada/whole', []),
      repo('acme/cut', ['GitHub cut the file list short']),
      repo('bob/one', []),
    ],
    schema: 1,
    syncedAt: new Date().toISOString(),
    unread: [{ name: 'bob/one', reason: '404 no tree' }],
  };
  await writeIndex(index, join(home, 'usedby', 'index.json'));

  const ask = async (...args: Array<string>): Promise<z.infer<typeof answerSchema>> => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [CLI, 'zod', '--json', ...args],
      { env: { PATH: process.env['PATH'], XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home } },
    );
    return answerSchema.parse(JSON.parse(stdout));
  };

  assert.deepEqual(await ask(), {
    complete: false,
    login: 'ada',
    partial: [{ name: 'acme/cut', warnings: ['GitHub cut the file list short'] }],
    unread: [{ name: 'bob/one', reason: '404 no tree' }],
  });
  assert.equal((await ask('--org', 'acme')).complete, false);
  assert.equal((await ask('--org', 'bob')).complete, false);
  const whole = { complete: true, login: 'ada', partial: [], unread: [] };
  assert.deepEqual(await ask('--org', 'ada'), whole);
});
