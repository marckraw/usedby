import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { describeGaps, formatProblems } from '../src/format.ts';
import { createGitHub } from '../src/github.ts';
import type { Index } from '../src/index-file.ts';
import { limitToOrgs } from '../src/query.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';
import type { FakeRepo } from './fake-github.ts';

const run = async (url: string, previous: Index | null) => {
  const { index } = await sync({
    definitions: parseDefinitions(null, 'test'),
    full: false,
    github: createGitHub('good', url),
    now: new Date(),
    onProgress: () => {},
    previous,
  });
  return index;
};

const repo = (name: string): FakeRepo => ({
  files: { 'package.json': '{"dependencies":{"zod":"4"}}' },
  name,
  pushedAt: 'a',
});

test('an organization that single sign-on hides is named, not passed over', async (t) => {
  const server = await startFakeGitHub([repo('ada/notes')]);
  t.after(server.close);
  server.sso.hiddenOrgs = '21,22';

  const index = await run(server.url, null);
  assert.deepEqual(index.hiddenOrgs, ['Acme', 'organization 22']);
  assert.match(describeGaps(index).join('\n'), /Missing from this answer: Acme, organization 22/);
  assert.match(formatProblems(index), /Acme .*single sign-on/);
  assert.throws(() => limitToOrgs(index, ['acme']), /Acme: no repositories.*single sign-on/);
  assert.deepEqual(describeGaps(limitToOrgs(index, ['ada'])), []);

  server.sso.hiddenOrgs = '';
  assert.deepEqual((await run(server.url, index)).hiddenOrgs, []);
});

test('a repository that becomes hidden keeps its record and does not stop the sync', async (t) => {
  const hidden: FakeRepo = repo('acme/api');
  const server = await startFakeGitHub([repo('ada/notes'), hidden]);
  t.after(server.close);
  const before = await run(server.url, null);

  hidden.graphqlOnly = true;
  hidden.refused = true;
  const during = await run(server.url, before);
  assert.equal(during.repos.length, 2);
  assert.deepEqual(during.unread, [
    { name: 'acme/api', reason: 'GitHub refuses this token (single sign-on)' },
  ]);

  hidden.graphqlOnly = false;
  hidden.refused = false;
  assert.deepEqual((await run(server.url, during)).unread, []);
});
