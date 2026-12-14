import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { createGitHub } from '../src/github.ts';
import type { Index } from '../src/index-file.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';
import type { FakeRepo } from './fake-github.ts';

const run = (url: string, previous: Index | null) =>
  sync({
    definitions: parseDefinitions(null, 'test'),
    full: false,
    github: createGitHub('good', url),
    now: new Date(),
    onProgress: () => {},
    previous,
  });

test('a new repository with the name of an old one does not get its record', async (t) => {
  const repo: FakeRepo = {
    files: { 'package.json': '{"dependencies":{"zod":"1"}}' },
    name: 'ada/one',
    pushedAt: 'a',
  };
  const server = await startFakeGitHub([repo]);
  t.after(server.close);
  const { index } = await run(server.url, null);
  const older = { ...index, repos: index.repos.map((record) => ({ ...record, id: 'id:older' })) };

  repo.files = { 'README.md': 'hi' };
  const replaced = await run(server.url, older);
  assert.equal(replaced.stats.read, 1);
  assert.deepEqual(replaced.index.repos[0]?.npm, []);

  repo.treeStatus = 404;
  const unreadable = await run(server.url, older);
  assert.deepEqual(unreadable.index.repos, []);
  assert.deepEqual(unreadable.index.unread, [{ name: 'ada/one', reason: '404 no tree' }]);
});
