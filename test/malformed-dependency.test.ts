import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { createGitHub } from '../src/github.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';

test('a malformed dependency does not hide the others, and is a problem', async (t) => {
  const server = await startFakeGitHub([
    {
      files: {
        'a/package.json': '{"dependencies":{"zod":"1","bad":{"version":"1"}}}',
        'b/package.json': '{"dependencies":["zod"],"devDependencies":{"zod":"2"}}',
        'c/package.json': '{"dependencies":{"zod":"3"},"devDependencies":null}',
      },
      name: 'ada/one',
      pushedAt: 'a',
    },
  ]);
  t.after(server.close);
  const { index } = await sync({
    definitions: parseDefinitions(null, 'test'),
    full: false,
    github: createGitHub('good', server.url),
    now: new Date(),
    onProgress: () => {},
    previous: null,
  });
  const [repo] = index.repos;
  assert.deepEqual(repo?.npm, [
    { path: 'a/package.json', ranges: { zod: '1' } },
    { path: 'b/package.json', ranges: { zod: '2' } },
    { path: 'c/package.json', ranges: { zod: '3' } },
  ]);
  assert.deepEqual(repo.warnings, [
    'a/package.json has a dependency that is not a name with a version',
    'b/package.json has a dependency that is not a name with a version',
  ]);
});
