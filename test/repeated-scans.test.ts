import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { extract } from '../src/extract.ts';

test('the files of a repository are searched once, not again for every marker', () => {
  const searched: Array<string> = [];
  class Texts extends Map<string, string> {
    override get(path: string): string | undefined {
      searched.push(path);
      return super.get(path);
    }
  }
  const workflow = '.github/workflows/ci.yml';
  const markers = Array.from({ length: 50 }, (_, index) => `app${index}/.chaperone.json`);
  const texts = new Texts([
    [workflow, 'CHAPERONE_VERSION: 0.9.0'],
    ...markers.map((path) => [path, '{}'] as const),
  ]);
  const { uses } = extract(parseDefinitions(null, 'test'), [workflow, ...markers], texts);
  assert.equal(uses.length, 50);
  assert.ok(uses.every(({ from, version }) => from === workflow && version === '0.9.0'));
  assert.equal(searched.filter((path) => path === workflow).length, 1);
});

test('a marker with its own version comes before the first file that has one', () => {
  const definitions = parseDefinitions(
    String.raw`{"projects":{"tool":{"file":".tool","fallbacks":[{"files":"**/.tool","pattern":"v(\\d+)"}]}}}`,
    'test',
  );
  const texts = new Map([
    ['a/.tool', 'none'],
    ['b/.tool', 'v2'],
    ['c/.tool', 'v3'],
  ]);
  const { uses } = extract(definitions, [...texts.keys()], texts);
  assert.deepEqual(
    uses.map(({ from, version }) => [from, version]),
    [
      ['b/.tool', '2'],
      ['b/.tool', '2'],
      ['c/.tool', '3'],
    ],
  );
});
