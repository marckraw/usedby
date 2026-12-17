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

const BUILT_IN = parseDefinitions(null, 'test');

type Ranges = Record<string, string>;

interface CatalogFields {
  catalog?: Ranges;
  catalogs?: Record<string, Ranges>;
}

interface Manifest extends CatalogFields {
  dependencies?: Ranges;
  devDependencies?: Ranges;
  workspaces?: Array<string> | (CatalogFields & { packages: Array<string> });
}

const manifest = (fields: Manifest): string => JSON.stringify(fields);

const setUp = async (t: TestContext, repos: Array<FakeRepo>) => {
  const server = await startFakeGitHub(repos);
  t.after(server.close);
  const run = async (previous: Index | null = null) => {
    server.requests.length = 0;
    return sync({
      definitions: BUILT_IN,
      full: false,
      github: createGitHub('good', server.url),
      now: new Date('2026-12-17T12:00:00Z'),
      onProgress: () => {},
      previous,
    });
  };
  return { run, server };
};

const syncOf = async (t: TestContext, repos: Array<FakeRepo>) => (await setUp(t, repos)).run();

/** Each place that uses the package, as "repository path version". */
const versions = (index: Index, project: string): Array<string> =>
  findUsages(index, project, BUILT_IN)
    .map(({ path, repo, version }) => `${repo} ${path} ${version}`)
    .toSorted();

const PNPM_WORKSPACE = `packages:
  - apps/*
catalog:
  react: ^19.1.0
  zod: 4.1.10
catalogs:
  legacy:
    react: ^18.3.1
`;

test('pnpm: the default and named catalogs of pnpm-workspace.yaml', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'apps/web/package.json': manifest({
          dependencies: { react: 'catalog:', zod: 'catalog:default' },
        }),
        'apps/old/package.json': manifest({ dependencies: { react: 'catalog:legacy' } }),
        'pnpm-workspace.yaml': PNPM_WORKSPACE,
      },
      name: 'ada/pnpm-site',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), [
    'ada/pnpm-site apps/old/package.json ^18.3.1',
    'ada/pnpm-site apps/web/package.json ^19.1.0',
  ]);
  // As written: YAML would make 4.1.10 the number 4.11.
  assert.deepEqual(versions(index, 'zod'), ['ada/pnpm-site apps/web/package.json 4.1.10']);
});

test('pnpm: the default catalog under catalog.entries, next to settings', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({ dependencies: { react: 'catalog:', unused: 'catalog:' } }),
        'pnpm-workspace.yaml': 'catalog:\n  unused: prune\n  entries:\n    react: ^19.2.0\n',
      },
      name: 'ada/pnpm-entries',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), ['ada/pnpm-entries package.json ^19.2.0']);
  // "unused" is a setting there, not a package.
  assert.deepEqual(versions(index, 'unused'), ['ada/pnpm-entries package.json catalog:']);
});

test('pnpm: a missing entry, catalog or file leaves the range as written', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({
          dependencies: { react: 'catalog:nope', vue: 'catalog:' },
        }),
        'pnpm-workspace.yaml': PNPM_WORKSPACE,
      },
      name: 'ada/pnpm-missing',
      pushedAt: 'a',
    },
    {
      files: { 'package.json': manifest({ dependencies: { react: 'catalog:' } }) },
      name: 'ada/pnpm-no-file',
      pushedAt: 'a',
    },
    {
      files: {
        'package.json': manifest({ dependencies: { react: 'catalog:' } }),
        'pnpm-workspace.yaml': 'catalog: [react\n',
      },
      name: 'ada/pnpm-broken',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), [
    'ada/pnpm-broken package.json catalog:',
    'ada/pnpm-missing package.json catalog:nope',
    'ada/pnpm-no-file package.json catalog:',
  ]);
  assert.deepEqual(versions(index, 'vue'), ['ada/pnpm-missing package.json catalog:']);
});

test('pnpm: an alias counts as its package, and workspace:, link: and file: stay as written', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({
          dependencies: {
            '@ada/ui': 'workspace:^',
            '@ada/utils': 'link:../utils',
            '@ada/vendored': 'file:./vendor/vendored',
            react17: 'npm:react@^17.0.2',
            react: 'catalog:',
          },
        }),
        'pnpm-workspace.yaml': PNPM_WORKSPACE,
      },
      name: 'ada/pnpm-forms',
      pushedAt: 'a',
    },
  ]);
  // Under its own name, react wins over the alias: that is what the code imports.
  assert.deepEqual(versions(index, 'react'), ['ada/pnpm-forms package.json ^19.1.0']);
  assert.deepEqual(versions(index, 'react17'), []);
  assert.deepEqual(versions(index, '@ada/ui'), ['ada/pnpm-forms package.json workspace:^']);
  assert.deepEqual(versions(index, '@ada/utils'), ['ada/pnpm-forms package.json link:../utils']);
  assert.deepEqual(versions(index, '@ada/vendored'), [
    'ada/pnpm-forms package.json file:./vendor/vendored',
  ]);
});

test('pnpm: a catalog entry can itself be an alias, or stay workspace:', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({ dependencies: { '@ada/ui': 'catalog:', lodash: 'catalog:' } }),
        'pnpm-workspace.yaml':
          "catalog:\n  lodash: npm:lodash-es@^4.17.21\n  '@ada/ui': workspace:^\n",
      },
      name: 'ada/pnpm-entry-forms',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'lodash-es'), ['ada/pnpm-entry-forms package.json ^4.17.21']);
  assert.deepEqual(versions(index, '@ada/ui'), ['ada/pnpm-entry-forms package.json workspace:^']);
});

const YARNRC = `nodeLinker: node-modules
catalog:
  react: ^19.1.0
catalogs:
  default:
    react: ^19.0.0
  legacy:
    react: ^18.3.1
`;

test('Yarn: the default and named catalogs of .yarnrc.yml', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        '.yarnrc.yml': YARNRC,
        'packages/a/package.json': manifest({ dependencies: { react: 'catalog:' } }),
        'packages/b/package.json': manifest({ dependencies: { react: 'catalog:legacy' } }),
        // Yarn reads this from catalogs.default, not from catalog.
        'packages/c/package.json': manifest({ dependencies: { react: 'catalog:default' } }),
      },
      name: 'ada/yarn-site',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), [
    'ada/yarn-site packages/a/package.json ^19.1.0',
    'ada/yarn-site packages/b/package.json ^18.3.1',
    'ada/yarn-site packages/c/package.json ^19.0.0',
  ]);
});

test('Yarn: a missing entry or .yarnrc.yml leaves the range as written', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        '.yarnrc.yml': YARNRC,
        'package.json': manifest({ dependencies: { react: 'catalog:nope', vue: 'catalog:' } }),
      },
      name: 'ada/yarn-missing',
      pushedAt: 'a',
    },
    {
      files: {
        '.yarnrc.yml': 'nodeLinker: pnp\n',
        'package.json': manifest({ dependencies: { react: 'catalog:' } }),
      },
      name: 'ada/yarn-no-catalog',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), [
    'ada/yarn-missing package.json catalog:nope',
    'ada/yarn-no-catalog package.json catalog:',
  ]);
  assert.deepEqual(versions(index, 'vue'), ['ada/yarn-missing package.json catalog:']);
});

test('Yarn: aliases, npm:<range>, and workspace:, portal:, patch: as written', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({
          dependencies: {
            '@ada/ui': 'workspace:*',
            '@ada/tool': 'portal:../tool',
            'is-odd': 'npm:^3.0.1',
            lodash: 'patch:lodash@npm%3A4.17.21#./lodash.patch',
            odd: 'npm:is-even@^1.0.0',
          },
        }),
      },
      name: 'ada/yarn-forms',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'is-odd'), ['ada/yarn-forms package.json ^3.0.1']);
  assert.deepEqual(versions(index, 'is-even'), ['ada/yarn-forms package.json ^1.0.0']);
  assert.deepEqual(versions(index, '@ada/ui'), ['ada/yarn-forms package.json workspace:*']);
  assert.deepEqual(versions(index, '@ada/tool'), ['ada/yarn-forms package.json portal:../tool']);
  assert.deepEqual(versions(index, 'lodash'), [
    'ada/yarn-forms package.json patch:lodash@npm%3A4.17.21#./lodash.patch',
  ]);
});

test('Bun: catalogs in the workspaces of the root package.json', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({
          workspaces: {
            catalog: { react: '^19.1.0' },
            catalogs: { testing: { vitest: '^3.2.0' } },
            packages: ['packages/*'],
          },
        }),
        'packages/app/package.json': manifest({
          dependencies: { react: 'catalog:' },
          devDependencies: { vitest: 'catalog:testing' },
        }),
      },
      name: 'ada/bun-site',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), ['ada/bun-site packages/app/package.json ^19.1.0']);
  assert.deepEqual(versions(index, 'vitest'), ['ada/bun-site packages/app/package.json ^3.2.0']);
});

test('Bun: catalogs at the top level, unless the workspaces have their own', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({
          catalogs: { default: { react: '^19.0.0' } },
          workspaces: ['packages/*'],
        }),
        'packages/app/package.json': manifest({ dependencies: { react: 'catalog:default' } }),
      },
      name: 'ada/bun-top',
      pushedAt: 'a',
    },
    {
      files: {
        // Bun reads only the catalog under workspaces then: the top level is not looked at.
        'package.json': manifest({
          catalog: { react: '^17.0.0', vue: '^3.5.0' },
          workspaces: { catalog: { react: '^19.1.0' }, packages: ['packages/*'] },
        }),
        'packages/app/package.json': manifest({
          dependencies: { react: 'catalog:', vue: 'catalog:' },
        }),
      },
      name: 'ada/bun-both',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), [
    'ada/bun-both packages/app/package.json ^19.1.0',
    'ada/bun-top packages/app/package.json ^19.0.0',
  ]);
  assert.deepEqual(versions(index, 'vue'), ['ada/bun-both packages/app/package.json catalog:']);
});

test('Bun: a missing entry or catalog, an alias, and workspace: as written', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({
          dependencies: {
            '@ada/ui': 'workspace:*',
            'bun-types': 'npm:@types/bun',
            react: 'catalog:',
          },
          devDependencies: { vitest: 'catalog:testing' },
          workspaces: { catalog: { vue: '^3.5.0' }, packages: ['packages/*'] },
        }),
      },
      name: 'ada/bun-forms',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), ['ada/bun-forms package.json catalog:']);
  assert.deepEqual(versions(index, 'vitest'), ['ada/bun-forms package.json catalog:testing']);
  // An alias without a range: the package it installs, at the alias as written.
  assert.deepEqual(versions(index, '@types/bun'), ['ada/bun-forms package.json npm:@types/bun']);
  assert.deepEqual(versions(index, 'bun-types'), []);
  assert.deepEqual(versions(index, '@ada/ui'), ['ada/bun-forms package.json workspace:*']);
});

test('npm: aliases count as their package; file:, git and URL ranges stay as written', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({
          dependencies: {
            '@ada/local': 'file:../local',
            '@ada/tarball': 'https://example.com/ada-tarball-1.0.0.tgz',
            '@ada/tool': 'github:ada/tool#v2.0.0',
            ui: 'npm:@ada/ui@^4.2.0',
          },
          workspaces: ['packages/*'],
        }),
      },
      name: 'ada/npm-forms',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, '@ada/ui'), ['ada/npm-forms package.json ^4.2.0']);
  assert.deepEqual(versions(index, 'ui'), []);
  assert.deepEqual(versions(index, '@ada/local'), ['ada/npm-forms package.json file:../local']);
  assert.deepEqual(versions(index, '@ada/tarball'), [
    'ada/npm-forms package.json https://example.com/ada-tarball-1.0.0.tgz',
  ]);
  assert.deepEqual(versions(index, '@ada/tool'), [
    'ada/npm-forms package.json github:ada/tool#v2.0.0',
  ]);
});

test('the nearest folder with catalogs decides, and its file wins in this order: pnpm, Yarn, Bun', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        '.yarnrc.yml': 'catalog:\n  react: ^18.0.0\n',
        'package.json': manifest({ dependencies: { react: 'catalog:' } }),
        'pnpm-workspace.yaml': 'catalog:\n  react: ^19.0.0\n',
        'tools/site/.yarnrc.yml': 'catalog:\n  react: ^17.0.0\n',
        'tools/site/package.json': manifest({ dependencies: { react: 'catalog:' } }),
        // A .yarnrc.yml without catalogs does not stop the search.
        'tools/site/web/.yarnrc.yml': 'nodeLinker: pnp\n',
        'tools/site/web/package.json': manifest({ dependencies: { react: 'catalog:' } }),
      },
      name: 'ada/nested',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'react'), [
    'ada/nested package.json ^19.0.0',
    'ada/nested tools/site/package.json ^17.0.0',
    'ada/nested tools/site/web/package.json ^17.0.0',
  ]);
});

test('a login in a catalog URL is not kept', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({ dependencies: { '@ada/x': 'catalog:' } }),
        'pnpm-workspace.yaml': "catalog:\n  '@ada/x': https://ada:s3cret@example.com/x.tgz\n",
      },
      name: 'ada/secret',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, '@ada/x'), [
    'ada/secret package.json https://***@example.com/x.tgz',
  ]);
});

test('catalog files are read only for repositories that name a catalog, in one more request', async (t) => {
  const { run, server } = await setUp(t, [
    {
      files: {
        'package.json': manifest({ dependencies: { react: '^19.1.0' } }),
        'pnpm-workspace.yaml': PNPM_WORKSPACE,
        '.yarnrc.yml': YARNRC,
      },
      name: 'ada/plain',
      pushedAt: 'a',
    },
    {
      files: {
        'apps/web/package.json': manifest({ dependencies: { react: 'catalog:' } }),
        'pnpm-workspace.yaml': PNPM_WORKSPACE,
      },
      name: 'ada/catalogs',
      pushedAt: 'a',
    },
  ]);
  await run();
  assert.deepEqual(
    server.requests.filter((request) => request.startsWith('graphql blobs')),
    ['graphql blobs 2', 'graphql blobs 1'],
  );

  // Without any catalog, a sync makes no request more than before.
  const { run: runPlain, server: plainServer } = await setUp(t, [
    {
      files: {
        'package.json': manifest({ dependencies: { react: '^19.1.0' } }),
        'pnpm-workspace.yaml': PNPM_WORKSPACE,
      },
      name: 'ada/plain',
      pushedAt: 'a',
    },
  ]);
  await runPlain();
  assert.deepEqual(
    plainServer.requests.filter((request) => request.startsWith('graphql blobs')),
    ['graphql blobs 1'],
  );
});

test('the next sync reads again what an older usedby kept as catalog: or npm:, once', async (t) => {
  const repos: Array<FakeRepo> = [
    {
      files: {
        'package.json': manifest({ dependencies: { react: 'catalog:' } }),
        'pnpm-workspace.yaml': PNPM_WORKSPACE,
      },
      name: 'ada/catalogs',
      pushedAt: 'a',
    },
    {
      files: { 'package.json': manifest({ dependencies: { ui: 'npm:@ada/ui@^4.2.0' } }) },
      name: 'ada/alias',
      pushedAt: 'a',
    },
    {
      files: { 'package.json': manifest({ dependencies: { react: '^19.1.0' } }) },
      name: 'ada/plain',
      pushedAt: 'a',
    },
  ];
  const { run } = await setUp(t, repos);
  const { index } = await run();
  // As an older usedby wrote it: no reader, and the ranges as written.
  const older: Index = {
    ...index,
    reader: undefined,
    repos: index.repos.map((repo) =>
      repo.name === 'ada/catalogs'
        ? { ...repo, npm: [{ path: 'package.json', ranges: { react: 'catalog:' } }] }
        : repo.name === 'ada/alias'
          ? { ...repo, npm: [{ path: 'package.json', ranges: { ui: 'npm:@ada/ui@^4.2.0' } }] }
          : repo,
    ),
  };
  const second = await run(older);
  assert.equal(second.stats.read, 2);
  assert.deepEqual(versions(second.index, 'react'), [
    'ada/catalogs package.json ^19.1.0',
    'ada/plain package.json ^19.1.0',
  ]);
  assert.deepEqual(versions(second.index, '@ada/ui'), ['ada/alias package.json ^4.2.0']);
  assert.equal((await run(second.index)).stats.read, 0);
});

test('chaperone and npm:chaperone-cli show the range from the catalog', async (t) => {
  const { index } = await syncOf(t, [
    {
      files: {
        'package.json': manifest({ devDependencies: { 'chaperone-cli': 'catalog:' } }),
        'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\ncatalog:\n  chaperone-cli: ^0.14.0\n",
      },
      name: 'ada/site',
      pushedAt: 'a',
    },
  ]);
  assert.deepEqual(versions(index, 'chaperone'), ['ada/site package.json ^0.14.0']);
  assert.deepEqual(versions(index, 'npm:chaperone-cli'), ['ada/site package.json ^0.14.0']);
});
