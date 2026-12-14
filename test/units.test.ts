import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseCommand } from '../src/args.ts';
import { parseDefinitions } from '../src/definitions.ts';
import { extract, readNpmRanges, wantedPaths } from '../src/extract.ts';
import { formatAge, printable } from '../src/format.ts';
import { rateLimitWait } from '../src/github.ts';
import { createLimiter } from '../src/limiter.ts';
import type { Index } from '../src/index-file.ts';
import { compareVersions, limitToOrgs, resolveOrgs } from '../src/query.ts';
import { lastPage } from '../src/sync.ts';

const usesIn = (files: Record<string, string>, config: string | null) => {
  const definitions = parseDefinitions(config, 'test');
  const paths = Object.keys(files);
  const texts = new Map(
    Object.entries(files).filter(([path]) => wantedPaths(definitions, paths).has(path)),
  );
  return extract(definitions, paths, texts).uses;
};

const chaperoneIn = (files: Record<string, string>) => usesIn(files, null);

test('the terraform definition in the README: each file has its own version', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const config = /```json\n([\s\S]*?)```/.exec(readme)?.[1] ?? '';
  const uses = usesIn(
    { 'a/.terraform-version': '1.9.0\n', 'b/.terraform-version': '1.5.7\n' },
    config,
  );
  assert.deepEqual(
    uses.map(({ path, version }) => [path, version]),
    [
      ['a/.terraform-version', '1.9.0'],
      ['b/.terraform-version', '1.5.7'],
    ],
  );
});

test('chaperone: the pin wins over what CI installs', () => {
  assert.deepEqual(
    chaperoneIn({
      '.chaperone.json': '{"chaperoneVersion":"0.12.0"}',
      '.github/workflows/ci.yml': 'CHAPERONE_VERSION: v0.5.0',
    }),
    [{ from: '.chaperone.json', path: '.chaperone.json', project: 'chaperone', version: '0.12.0' }],
  );
});

test('chaperone: without a pin, the version comes from CI or a script', () => {
  const ci = chaperoneIn({
    '.chaperone.json': '{}',
    '.github/workflows/ci.yml': 'CHAPERONE_VERSION: v0.5.0',
  });
  assert.equal(ci[0]?.version, '0.5.0');
  assert.equal(ci[0]?.from, '.github/workflows/ci.yml');
  const script = chaperoneIn({
    '.chaperone.json': '{}',
    'scripts/chaperone.mjs': "const VERSION = '0.8.0';",
  });
  assert.equal(script[0]?.version, '0.8.0');
});

test('chaperone: each config counts, fixtures do not, and no version is null', () => {
  assert.deepEqual(
    chaperoneIn({
      'apps/mobile/.chaperone.json': '{}',
      'fixtures/project/.chaperone.json': '{"chaperoneVersion":"0.1.0"}',
    }),
    [{ from: null, path: 'apps/mobile/.chaperone.json', project: 'chaperone', version: null }],
  );
});

test('package.json: what is installed wins over what is only a peer', () => {
  assert.deepEqual(
    readNpmRanges('{"devDependencies":{"a":"2"},"peerDependencies":{"a":">=1","b":"1"}}')?.ranges,
    { a: '2', b: '1' },
  );
  assert.deepEqual(readNpmRanges('{"dependencies":[]}'), { malformed: true, ranges: {} });
  assert.equal(readNpmRanges('{{name}}'), null);
});

test('definitions: a bad config is refused with its place', () => {
  assert.throws(() => parseDefinitions('{', 'config.json'), /config\.json is not valid JSON/);
  assert.throws(
    () => parseDefinitions('{"projects":{"x":{"files":"a"}}}', 'config.json'),
    /config\.json is not valid/,
  );
  assert.throws(
    () =>
      parseDefinitions(
        '{"projects":{"x":{"file":"a","fallbacks":[{"files":"b","pattern":"("}]}}}',
        'config.json',
      ),
    /regular expression/,
  );
});

test('arguments', () => {
  assert.deepEqual(parseCommand(['zod']), {
    json: false,
    kind: 'find',
    orgs: [],
    project: 'zod',
    refresh: false,
  });
  assert.deepEqual(parseCommand(['sync', '--full']), { force: false, full: true, kind: 'sync' });
  assert.deepEqual(parseCommand(['sync', '--force']), { force: true, full: false, kind: 'sync' });
  assert.deepEqual(parseCommand([]), { kind: 'help' });
  assert.throws(() => parseCommand(['zod', 'react']), /expected one project/);
  assert.throws(() => parseCommand(['zod', '--full']), /--full belongs to/);
  assert.throws(() => parseCommand(['zod', '--refresh', '--force']), /--force belongs to/);
  assert.throws(() => parseCommand(['problems', '--force']), /does not take that option/);
  const filtered = parseCommand(['zod', '--org', 'acme', '--org=@me']);
  assert.deepEqual(filtered.kind === 'find' && filtered.orgs, ['acme', '@me']);
  assert.throws(() => parseCommand(['sync', '--json']), /does not take/);
  assert.throws(() => parseCommand(['sync', '--org', 'acme']), /does not take/);
  assert.throws(() => parseCommand(['--nope']), /--nope/);
});

const emptyRepo = (name: string) => ({
  archived: false,
  branch: 'main',
  fork: false,
  id: name,
  name,
  npm: [],
  private: true,
  pushedAt: null,
  uses: [],
  warnings: [],
});

test('organizations: one, several, your own account, in any letter case', () => {
  const index: Index = {
    definitions: '',
    login: 'ada',
    repos: ['Acme/api', 'acme-labs/web', 'ada/notes'].map(emptyRepo),
    schema: 1,
    syncedAt: '2026-12-14T12:00:00Z',
    unread: [
      { name: 'Acme/broken', reason: '404' },
      { name: 'ada/broken', reason: '404' },
    ],
  };
  const names = (...orgs: Array<string>) =>
    limitToOrgs(index, resolveOrgs(index, orgs)).repos.map(({ name }) => name);

  assert.equal(limitToOrgs(index, []), index);
  assert.deepEqual(names('acme'), ['Acme/api']);
  assert.deepEqual(names('@me', 'ACME'), ['Acme/api', 'ada/notes']);
  assert.deepEqual(
    limitToOrgs(index, ['acme']).unread.map(({ name }) => name),
    ['Acme/broken'],
  );
  assert.throws(() => names('acme', 'acne'), /of acne in the index\. It has: Acme, acme-labs, ada/);
});

test('versions sort newest first, undeclared last', () => {
  assert.deepEqual(
    ['0.9.0', null, '^0.12.1', '0.12.0', 'workspace:*', '1'].toSorted(compareVersions),
    ['1', '^0.12.1', '0.12.0', '0.9.0', null, 'workspace:*'],
  );
});

test('text from repositories cannot steer the terminal', () => {
  assert.equal(printable('a\u001B[31mb‮'), 'a?[31mb?');
});

test('ages', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  assert.equal(formatAge(new Date('2026-12-14T11:59:40Z'), now), 'just now');
  assert.equal(formatAge(new Date('2026-12-14T11:59:00Z'), now), '1 minute ago');
  assert.equal(formatAge(new Date('2026-12-11T12:00:00Z'), now), '3 days ago');
});

test('pages and rate limits are read from headers', () => {
  assert.equal(
    lastPage(
      '<https://x/y?per_page=100&page=2>; rel="next", <https://x/y?per_page=100&page=12>; rel="last"',
    ),
    12,
  );
  assert.equal(lastPage(null), 1);
  assert.equal(rateLimitWait(403, new Headers({ 'retry-after': '30' }), 0), 30_000);
  assert.equal(
    rateLimitWait(
      403,
      new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '60' }),
      10_000,
    ),
    50_000,
  );
  assert.equal(rateLimitWait(403, new Headers(), 0), null);
  assert.equal(rateLimitWait(404, new Headers({ 'retry-after': '30' }), 0), null);
});

test('the limiter keeps to its window and its concurrency', async () => {
  const limit = createLimiter({ concurrency: 2, perWindow: 4, windowMs: 100 });
  let running = 0;
  let most = 0;
  const starts: Array<number> = [];
  const begin = performance.now();
  await Promise.all(
    Array.from({ length: 10 }, () =>
      limit(async () => {
        starts.push(performance.now() - begin);
        running += 1;
        most = Math.max(most, running);
        await new Promise((resolve) => {
          setTimeout(resolve, 1);
        });
        running -= 1;
      }),
    ),
  );
  assert.equal(most, 2);
  assert.ok((starts[3] ?? 0) < 90, 'the first four start at once');
  assert.ok((starts[4] ?? 0) >= 95, 'the fifth waits for the window');
  assert.ok((starts[8] ?? 0) >= 195, 'the ninth waits for the next one');
});
