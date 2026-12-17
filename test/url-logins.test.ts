import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDefinitions } from '../src/definitions.ts';
import { extract, readNpmRanges } from '../src/extract.ts';

test('a login in a dependency URL is not kept', () => {
  const read = readNpmRanges(
    JSON.stringify({
      dependencies: {
        alias: 'npm:@acme/ui@4.0.0',
        bare: 'git+ssh://git@github.com/acme/a.git#v1',
        both: 'git+https://ada:s3cret@github.com/acme/b.git#v2',
        odd: 'https://ada:s3@cret@example.com/c.tgz',
        plain: '^4.0.0',
        scoped: 'https://registry.example.com/@acme/d/-/d-1.0.0.tgz',
        token: 'https://s3cret@example.com/e.tgz',
      },
    }),
  );
  assert.deepEqual(read?.ranges, {
    // An alias counts as the package it installs.
    '@acme/ui': '4.0.0',
    bare: 'git+ssh://git@github.com/acme/a.git#v1',
    both: 'git+https://***@github.com/acme/b.git#v2',
    odd: 'https://***@example.com/c.tgz',
    plain: '^4.0.0',
    scoped: 'https://registry.example.com/@acme/d/-/d-1.0.0.tgz',
    token: 'https://***@example.com/e.tgz',
  });
});

test('nor in the version of a defined project', () => {
  const texts = new Map([
    ['.chaperone.json', '{"chaperoneVersion":"https://ada:s3cret@example.com/x"}'],
  ]);
  const { uses } = extract(parseDefinitions(null, 'test'), [...texts.keys()], texts);
  assert.equal(uses[0]?.version, 'https://***@example.com/x');
});
