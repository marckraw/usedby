import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startFakeGitHub } from './fake-github.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');

test('the command: sync, then answer from the index alone', async (t) => {
  const server = await startFakeGitHub([
    {
      files: { '.chaperone.json': '{"chaperoneVersion":"0.12.0"}' },
      name: 'ada/one',
      pushedAt: '2026-12-01T00:00:00Z',
    },
  ]);
  const home = await mkdtemp(join(tmpdir(), 'usedby-'));
  t.after(() => rm(home, { force: true, recursive: true }));

  const run = (...args: Array<string>) =>
    new Promise<{ code: number; stderr: string; stdout: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [CLI, ...args],
        {
          env: {
            GH_TOKEN: 'good',
            GITHUB_API_URL: server.url,
            PATH: process.env['PATH'],
            XDG_CACHE_HOME: home,
            XDG_CONFIG_HOME: home,
          },
        },
        (_error, stdout, stderr) => {
          resolve({ code: child.exitCode ?? -1, stderr, stdout });
        },
      );
    });

  const early = await run('chaperone');
  assert.equal(early.code, 2);
  assert.match(early.stderr, /run "usedby sync" first/);

  const synced = await run('sync');
  assert.equal(synced.code, 0, synced.stderr);
  assert.match(synced.stderr, /read 1 of 1 repositories/);
  const { mode } = await stat(join(home, 'usedby', 'index.json'));
  assert.equal(mode & 0o777, 0o600);

  server.close();
  const used = await run('chaperone');
  assert.equal(used.code, 0);
  assert.match(used.stdout, /used by 1 repository\./);
  assert.match(used.stdout, /ada\/one +0\.12\.0 +\.chaperone\.json +2026-12-01/);

  const mine = await run('chaperone', '--org', '@me');
  assert.match(mine.stdout, /used by 1 repository in ada\./);
  const typo = await run('chaperone', '--org', 'adda');
  assert.equal(typo.code, 2);
  assert.match(typo.stderr, /no repositories of adda/);

  assert.equal((await run('left-pad')).code, 1);
  const json = await run('left-pad', '--json');
  assert.match(json.stdout, /"usages": \[\]/);
});
