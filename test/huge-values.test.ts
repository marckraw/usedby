import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { extract, readNpmRanges } from '../src/extract.ts';
import { formatUsages } from '../src/format.ts';

const HUGE = '9'.repeat(500_000);

test('a huge version is cut when it is read', () => {
  const ranges =
    readNpmRanges(JSON.stringify({ dependencies: { [HUGE]: '1', zod: HUGE } }))?.ranges ?? {};
  assert.deepEqual(Object.keys(ranges), ['zod']);
  assert.equal(ranges['zod']?.length, 257);

  const pinned = new Map([['.chaperone.json', JSON.stringify({ chaperoneVersion: HUGE })]]);
  const inCi = new Map([
    ['.chaperone.json', '{}'],
    ['.github/workflows/ci.yml', `CHAPERONE_VERSION: 1.0.${HUGE}`],
  ]);
  for (const texts of [pinned, inCi]) {
    const { uses } = extract(parseDefinitions(null, 'test'), [...texts.keys()], texts);
    assert.equal(uses[0]?.version?.length, 257);
  }
});

test('an ordinary long range is kept whole', () => {
  const range = `git+ssh://git@github.com/acme/${'long-name-'.repeat(15)}.git#v1.0.0`;
  assert.equal(readNpmRanges(JSON.stringify({ dependencies: { a: range } }))?.ranges['a'], range);
});

test('one huge value cannot flood the terminal', () => {
  const usages = Array.from({ length: 600 }, (_, index) => ({
    archived: false,
    fork: false,
    from: HUGE,
    path: HUGE,
    private: true,
    pushedAt: null,
    repo: `ada/r${index}`,
    version: index === 0 ? HUGE : '1.0.0',
  }));
  assert.ok(formatUsages('zod', [], usages).length < 250_000);
});
