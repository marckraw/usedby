import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/definitions.ts';
import { createGitHub } from '../src/github.ts';
import type { Index } from '../src/index-file.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';
import type { FakeRepo } from './fake-github.ts';

const run = async (url: string, config: string | null, previous: Index | null) =>
  sync({
    ...parseConfig(config, 'test'),
    force: false,
    full: false,
    github: createGitHub('good', url),
    now: new Date(),
    onProgress: () => {},
    previous,
  });

const repo = (name: string, more: Partial<FakeRepo> = {}): FakeRepo => ({
  files: { 'package.json': '{"dependencies":{"zod":"4"}}' },
  name,
  pushedAt: 'a',
  ...more,
});

const IGNORE = '{"ignoreOrgs":["ACME"]}';
const namesOf = ({ repos }: Index): Array<string> => repos.map(({ name }) => name);

test('an ignored organization is not read, and leaves the index', async (t) => {
  const server = await startFakeGitHub([
    repo('ada/notes'),
    repo('acme/api'),
    repo('acme/fork', { graphqlOnly: true }),
  ]);
  t.after(server.close);

  const first = await run(server.url, IGNORE, null);
  assert.deepEqual(namesOf(first.index), ['ada/notes']);
  assert.deepEqual(
    server.requests.filter((request) => request.startsWith('tree')),
    ['tree ada/notes'],
  );

  // Wanted again: only what is missing is read.
  const all = await run(server.url, null, first.index);
  assert.equal(all.stats.read, 1);
  assert.deepEqual(namesOf(all.index), ['acme/api', 'ada/notes']);

  const again = await run(server.url, IGNORE, all.index);
  assert.deepEqual([again.stats.read, again.stats.removed], [0, 1]);
  assert.deepEqual(namesOf(again.index), ['ada/notes']);
});

test('an ignored organization that single sign-on hides is not missing', async (t) => {
  const server = await startFakeGitHub([repo('ada/notes')]);
  t.after(server.close);
  server.sso.hiddenOrgs = '21';
  assert.deepEqual((await run(server.url, null, null)).index.hiddenOrgs, ['Acme']);
  assert.deepEqual((await run(server.url, IGNORE, null)).index.hiddenOrgs, []);
});
