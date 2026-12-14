import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configPath } from '../src/definitions.ts';
import { indexPath } from '../src/index-file.ts';

const VARIABLES = ['XDG_CACHE_HOME', 'XDG_CONFIG_HOME'] as const;

test('a relative cache or config folder is ignored, an absolute one is used', (t) => {
  const before = VARIABLES.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of before) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  for (const value of ['.', 'cache', '../cache', '']) {
    process.env['XDG_CACHE_HOME'] = value;
    process.env['XDG_CONFIG_HOME'] = value;
    assert.equal(indexPath(), join(homedir(), '.cache', 'usedby', 'index.json'));
    assert.equal(configPath(), join(homedir(), '.config', 'usedby', 'config.json'));
  }

  process.env['XDG_CACHE_HOME'] = '/var/cache-of-ada';
  process.env['XDG_CONFIG_HOME'] = '/etc/config-of-ada';
  assert.equal(indexPath(), '/var/cache-of-ada/usedby/index.json');
  assert.equal(configPath(), '/etc/config-of-ada/usedby/config.json');
});
