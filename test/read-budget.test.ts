import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { createGitHub } from '../src/github.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';

const manifest = (megabytes: number) =>
  JSON.stringify({ dependencies: { zod: '1' }, padding: ' '.repeat(megabytes * 1_000_000) });

test('files that are too large together are left out, the largest first, and named as a problem', async (t) => {
  const server = await startFakeGitHub([
    {
      files: {
        'a/package.json': manifest(18),
        'b/package.json': manifest(3),
        'c/package.json': manifest(0),
      },
      name: 'ada/huge',
      pushedAt: 'a',
    },
    { files: { 'package.json': manifest(0) }, name: 'ada/one', pushedAt: 'a' },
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
  assert.deepEqual(
    index.repos.map(({ name, npm, warnings }) => [name, npm.map(({ path }) => path), warnings]),
    [
      [
        'ada/huge',
        ['b/package.json', 'c/package.json'],
        ['1 of its dependency files were not read: together they are over 20 MB'],
      ],
      ['ada/one', ['package.json'], []],
    ],
  );
});
