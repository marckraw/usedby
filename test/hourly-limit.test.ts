import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { createGitHub } from '../src/github.ts';
import type { Index } from '../src/index-file.ts';
import { checkQuota } from '../src/quota.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';
import type { FakeRepo } from './fake-github.ts';

const run = (url: string, { force = false, previous = null as Index | null } = {}) =>
  sync({
    definitions: parseDefinitions(null, 'test'),
    force,
    full: false,
    github: createGitHub('good', url),
    ignoreOrgs: [],
    now: new Date(),
    onProgress: () => {},
    previous,
  });

const repos = (count: number): Array<FakeRepo> =>
  Array.from({ length: count }, (_, index) => ({
    files: { 'package.json': '{}' },
    name: `ada/r${index}`,
    pushedAt: 'a',
  }));

const treesOf = (requests: ReadonlyArray<string>): number =>
  requests.filter((request) => request.startsWith('tree ')).length;

test('a sync that would use up the hourly limit stops before it reads a repository', async (t) => {
  const server = await startFakeGitHub(repos(120));
  t.after(server.close);
  server.state.pageSize = 100;
  server.state.quota = { limit: 1000, remaining: 300, resetInMinutes: 34 };

  await assert.rejects(
    run(server.url),
    /120 repositories.*300 of 1000.*again in 34 minutes.*usedby sync --force/s,
  );
  assert.equal(treesOf(server.requests), 0);

  const { stats } = await run(server.url, { force: true });
  assert.equal(stats.read, 120);
});

test('a sync of a few changed repositories goes on, whatever is left for other tools', async (t) => {
  const all = repos(120);
  const server = await startFakeGitHub(all);
  t.after(server.close);
  server.state.pageSize = 100;
  const { index } = await run(server.url);

  for (const repo of all.slice(0, 3)) {
    repo.pushedAt = 'b';
  }
  server.state.quota = { limit: 1000, remaining: 40, resetInMinutes: 34 };
  assert.equal((await run(server.url, { previous: index })).stats.read, 3);
});

const NOW = new Date('2026-12-14T22:30:00Z');
const quota = (remaining: number, limit = 5000) => ({
  limit,
  remaining,
  resetAt: NOW.getTime() + 20 * 60_000,
});

const check =
  (needed: number, remaining: number, force = false) =>
  () => {
    checkQuota({ force, needed, now: NOW, quota: quota(remaining) });
  };

test('the limit keeps a fifth of the hour for other tools', () => {
  assert.doesNotThrow(check(2500, 3500));
  assert.throws(check(2500, 3499), /again in 20 minutes/);
  assert.doesNotThrow(check(2500, 3499, true));
  // GitHub says nothing about a limit: there is nothing to go by.
  assert.doesNotThrow(() => {
    checkQuota({ force: false, needed: 9000, now: NOW, quota: null });
  });
});

test('more than is left cannot be forced: it would fail halfway and leave nothing', () => {
  assert.throws(check(2500, 2499, true), /again in 20 minutes/);
  assert.throws(check(10, 9, true), /again in 20 minutes/);
});

test('waiting is not suggested when it would not help', () => {
  assert.throws(check(4500, 5000), ({ message }: Error) => {
    assert.match(message, /usedby sync --force/);
    assert.doesNotMatch(message, /again in/);
    return true;
  });
  assert.throws(check(6000, 5000), ({ message }: Error) => {
    assert.match(message, /ignoreOrgs/);
    assert.doesNotMatch(message, /again in|--force/);
    return true;
  });
});

test('a sync that takes nearly the whole hour is told to wait and then force', () => {
  assert.throws(check(4500, 3000), /"usedby sync --force" in 20 minutes/);
  // With --force already given, waiting is enough.
  assert.throws(check(4500, 3000, true), /Try again in 20 minutes/);
});
