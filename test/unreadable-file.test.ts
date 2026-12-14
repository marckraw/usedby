import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseDefinitions } from '../src/definitions.ts';
import { UserError } from '../src/errors.ts';
import { createGitHub, GitHubError } from '../src/github.ts';
import type { Index } from '../src/index-file.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';

const packageJson = (name: string) => JSON.stringify({ dependencies: { [name]: '1' } });

const run = (url: string, previous: Index | null) =>
  sync({
    definitions: parseDefinitions(null, 'test'),
    full: false,
    github: createGitHub('good', url),
    now: new Date(),
    onProgress: () => {},
    previous,
  });

test('a file GitHub cannot give leaves the other repositories readable, and is tried again', async (t) => {
  const server = await startFakeGitHub([
    { files: { 'package.json': packageJson('zod') }, name: 'ada/good', pushedAt: 'a' },
    { files: { 'package.json': packageJson('zod') }, name: 'ada/bad', pushedAt: 'a' },
  ]);
  t.after(server.close);
  server.state.failBlob = 'sha:ada/bad|package.json';

  const { index } = await run(server.url, null);
  assert.deepEqual(
    index.repos.map(({ name }) => name),
    ['ada/good'],
  );
  assert.deepEqual(index.unread, [{ name: 'ada/bad', reason: 'package.json: 403 too much' }]);

  server.state.failBlob = null;
  const next = await run(server.url, index);
  assert.deepEqual(next.index.unread, []);
  assert.equal(next.index.repos.length, 2);
});

test('when GitHub gives no file at all, the sync stops instead of asking for each', async (t) => {
  const server = await startFakeGitHub(
    Array.from({ length: 200 }, (_, index) => ({
      files: { 'package.json': packageJson('zod') },
      name: `ada/r${index}`,
      pushedAt: 'a',
    })),
  );
  t.after(server.close);
  server.state.failGraphqlAbove = 0;
  await assert.rejects(run(server.url, null), GitHubError);
  const queries = server.requests.filter((request) => request.startsWith('graphql blobs')).length;
  assert.ok(queries < 200, `${queries} queries`);
  // The queries already on their way: without a server they would retry for minutes.
  for (let seen = -1; seen !== server.requests.length;) {
    seen = server.requests.length;
    await sleep(100);
  }
});

test("GitHub's errors are messages for the user, not crashes", () => {
  assert.ok(new GitHubError(404, '404 Not Found') instanceof UserError);
});
