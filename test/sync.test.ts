import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { createGitHub } from '../src/github.ts';
import type { Index } from '../src/index-file.ts';
import { findUsages } from '../src/query.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';
import type { FakeRepo } from './fake-github.ts';

const DEFINITIONS = parseDefinitions(null, 'test');

const packageJson = (dependencies: Record<string, string>): string =>
  JSON.stringify({ dependencies });

const setUp = async (t: TestContext, repos: Array<FakeRepo>) => {
  const server = await startFakeGitHub(repos);
  t.after(server.close);
  const github = createGitHub('good', server.url);
  const run = async (previous: Index | null, full = false, definitions = DEFINITIONS) => {
    server.requests.length = 0;
    return sync({
      definitions,
      full,
      github,
      now: new Date('2026-12-14T12:00:00Z'),
      onProgress: () => {},
      previous,
    });
  };
  return { run, server };
};

const threeRepos = (): Array<FakeRepo> => [
  { files: { 'package.json': packageJson({ zod: '^4.0.0' }) }, name: 'ada/one', pushedAt: 'a' },
  { files: { 'README.md': 'hi' }, name: 'ada/two', pushedAt: 'a' },
  {
    files: {
      'apps/web/package.json': packageJson({ zod: '3.25.0' }),
      'node_modules/x/package.json': packageJson({ zod: '1.0.0' }),
    },
    name: 'ada/three',
    pushedAt: 'a',
  },
];

const zodVersions = (index: Index) =>
  findUsages(index, 'zod', new Set()).map(({ repo, version }) => `${repo} ${version}`);

test('the first sync reads every page of repositories and finds nested packages', async (t) => {
  const { run } = await setUp(t, threeRepos());
  const { index, stats } = await run(null);
  assert.deepEqual(zodVersions(index), ['ada/one ^4.0.0', 'ada/three 3.25.0']);
  assert.deepEqual(stats, { read: 3, removed: 0, total: 3 });
});

test('a later sync reads only what was pushed to, and drops what is gone', async (t) => {
  const repos = threeRepos();
  const { run, server } = await setUp(t, repos);
  const first = await run(null);
  repos.pop();
  repos[0] = {
    files: { 'package.json': packageJson({ zod: '^4.6.0' }) },
    name: 'ada/one',
    pushedAt: 'b',
  };
  const { index, stats } = await run(first.index);
  assert.deepEqual(zodVersions(index), ['ada/one ^4.6.0']);
  assert.deepEqual(stats, { read: 1, removed: 1, total: 2 });
  assert.deepEqual(server.requests, ['tree ada/one', 'graphql blobs 1']);
});

test('a repository only GraphQL lists is found, and kept up to date', async (t) => {
  const repos = threeRepos();
  const fork: FakeRepo = {
    files: { 'package.json': packageJson({ zod: '2.0.0' }) },
    graphqlOnly: true,
    name: 'bob/fork',
    pushedAt: 'a',
  };
  repos.push(fork);
  const { run } = await setUp(t, repos);
  const first = await run(null);
  assert.ok(zodVersions(first.index).includes('bob/fork 2.0.0'));
  fork.pushedAt = 'b';
  fork.files = { 'package.json': packageJson({ zod: '2.1.0' }) };
  const { index } = await run(first.index);
  assert.ok(zodVersions(index).includes('bob/fork 2.1.0'));
});

test('a repository that cannot be read keeps its record, is named, and is tried again', async (t) => {
  const repos = threeRepos();
  const { run } = await setUp(t, repos);
  const first = await run(null);
  const broken: FakeRepo = {
    files: { 'package.json': packageJson({ zod: '9.0.0' }) },
    name: 'ada/one',
    pushedAt: 'b',
    treeStatus: 404,
  };
  repos[0] = broken;
  const second = await run(first.index);
  assert.deepEqual(second.index.unread, [{ name: 'ada/one', reason: '404 no tree' }]);
  assert.ok(zodVersions(second.index).includes('ada/one ^4.0.0'));

  delete broken.treeStatus;
  const third = await run(second.index);
  assert.deepEqual(third.index.unread, []);
  assert.ok(zodVersions(third.index).includes('ada/one 9.0.0'));
});

test('an empty repository is not a problem', async (t) => {
  const { run } = await setUp(t, [
    { files: {}, name: 'ada/empty', pushedAt: 'a', treeStatus: 409 },
  ]);
  const { index } = await run(null);
  assert.deepEqual(index.unread, []);
  assert.equal(index.repos.length, 1);
});

test('another account or other definitions start over', async (t) => {
  const { run, server } = await setUp(t, threeRepos());
  const { index } = await run(null);
  const definitions = parseDefinitions('{"projects":{"readme":{"file":"README.md"}}}', 'test');
  const changed = await run(index, false, definitions);
  assert.equal(changed.stats.read, 3);
  assert.equal(findUsages(changed.index, 'readme', new Set(['readme'])).length, 1);
  server.state.login = 'bob';
  assert.equal((await run(index)).stats.read, 3);
});

test('a query GitHub finds too large is split', async (t) => {
  const { run, server } = await setUp(t, threeRepos());
  server.state.failGraphqlAbove = 1;
  const { index } = await run(null);
  assert.equal(zodVersions(index).length, 2);
});

test('a refused token says what to do', async (t) => {
  const { server } = await setUp(t, []);
  await assert.rejects(
    sync({
      definitions: DEFINITIONS,
      full: false,
      github: createGitHub('bad', server.url),
      now: new Date(),
      onProgress: () => {},
      previous: null,
    }),
    /gh auth login/,
  );
});
