import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import type { Definitions } from '../src/definitions.ts';
import { createGitHub } from '../src/github.ts';
import type { Index } from '../src/index-file.ts';
import { findUsages } from '../src/query.ts';
import { sync } from '../src/sync.ts';
import { startFakeGitHub } from './fake-github.ts';
import type { FakeRepo } from './fake-github.ts';

const BUILT_IN = parseDefinitions(null, 'test');

const devDependencies = (ranges: Record<string, string>): string =>
  JSON.stringify({ devDependencies: ranges });

const syncOf = async (
  t: TestContext,
  repos: Array<FakeRepo>,
  definitions: Definitions = BUILT_IN,
  previous: Index | null = null,
) => {
  const server = await startFakeGitHub(repos);
  t.after(server.close);
  return sync({
    definitions,
    full: false,
    github: createGitHub('good', server.url),
    now: new Date('2026-12-16T12:00:00Z'),
    onProgress: () => {},
    previous,
  });
};

const rows = (index: Index, project: string, definitions: Definitions = BUILT_IN) =>
  findUsages(index, project, definitions).map(
    ({ from, path, repo, version }) => `${repo} ${version} ${path} ${from}`,
  );

const chaperoneRepos = (): Array<FakeRepo> => [
  {
    files: { 'package.json': devDependencies({ 'chaperone-cli': '^0.13.0' }) },
    name: 'ada/only-npm',
    pushedAt: 'a',
  },
  {
    files: {
      '.chaperone.json': JSON.stringify({ chaperoneVersion: '0.12.0' }),
      '.github/workflows/ci.yml': 'env:\n  CHAPERONE_VERSION: 0.12.0\n',
      'package.json': devDependencies({ 'chaperone-cli': '0.13.0' }),
    },
    name: 'ada/both',
    pushedAt: 'a',
  },
  {
    files: { '.chaperone.json': JSON.stringify({ chaperoneVersion: '0.10.1' }) },
    name: 'ada/old-pin',
    pushedAt: 'a',
  },
];

test('chaperone counts the chaperone-cli dependency, and it wins over an old pin', async (t) => {
  const { index } = await syncOf(t, chaperoneRepos());
  assert.deepEqual(rows(index, 'chaperone'), [
    'ada/only-npm ^0.13.0 package.json package.json',
    'ada/both 0.13.0 package.json package.json',
    'ada/old-pin 0.10.1 .chaperone.json .chaperone.json',
  ]);
});

test('npm:chaperone-cli still asks for the package alone', async (t) => {
  const { index } = await syncOf(t, chaperoneRepos());
  assert.deepEqual(rows(index, 'npm:chaperone-cli'), [
    'ada/only-npm ^0.13.0 package.json package.json',
    'ada/both 0.13.0 package.json package.json',
  ]);
});

test('a user definition can name its npm package', async (t) => {
  const definitions = parseDefinitions(
    JSON.stringify({
      projects: {
        tool: {
          fallbacks: [{ files: '.tool-version', pattern: String.raw`(\d+\.\d+\.\d+)` }],
          file: '.tool-version',
          npm: '@ada/tool',
        },
      },
    }),
    'test',
  );
  const { index } = await syncOf(
    t,
    [
      { files: { '.tool-version': '1.2.0\n' }, name: 'ada/file', pushedAt: 'a' },
      {
        files: {
          'apps/web/package.json': JSON.stringify({ dependencies: { '@ada/tool': '^2.0.0' } }),
        },
        name: 'ada/package',
        pushedAt: 'a',
      },
    ],
    definitions,
  );
  assert.deepEqual(rows(index, 'tool', definitions), [
    'ada/package ^2.0.0 apps/web/package.json apps/web/package.json',
    'ada/file 1.2.0 .tool-version .tool-version',
  ]);
});

test('adding npm to a definition does not make the next sync read everything again', async (t) => {
  const without = parseDefinitions('{"projects":{"tool":{"file":".tool-version"}}}', 'test');
  const withNpm = parseDefinitions(
    '{"projects":{"tool":{"file":".tool-version","npm":"@ada/tool"}}}',
    'test',
  );
  const repos = chaperoneRepos();
  const first = await syncOf(t, repos, without);
  const second = await syncOf(t, repos, withNpm, first.index);
  assert.equal(second.stats.read, 0);
});

test('npm must name a package', () => {
  assert.throws(
    () => parseDefinitions('{"projects":{"tool":{"file":".tool-version","npm":""}}}', 'test'),
    /not valid/,
  );
});

test('a package.json in an ignored folder does not count, nor hide the real pin', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        '.chaperone.json': JSON.stringify({ chaperoneVersion: '0.12.0' }),
        'test/fixtures/project/package.json': devDependencies({ 'chaperone-cli': '0.0.1' }),
      },
      name: 'ada/fixtures',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(rows(index, 'chaperone'), [
    'ada/fixtures 0.12.0 .chaperone.json .chaperone.json',
  ]);
  assert.deepEqual(rows(index, 'npm:chaperone-cli'), [
    'ada/fixtures 0.0.1 test/fixtures/project/package.json test/fixtures/project/package.json',
  ]);
});
