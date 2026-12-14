import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHub } from '../src/github.ts';

const createWith = (t: { after: (restore: () => void) => void }, url: string) => {
  const before = process.env['GITHUB_API_URL'];
  t.after(() => {
    if (before === undefined) {
      delete process.env['GITHUB_API_URL'];
    } else {
      process.env['GITHUB_API_URL'] = before;
    }
  });
  process.env['GITHUB_API_URL'] = url;
  return () => createGitHub('good');
};

test('GITHUB_API_URL cannot send the token to another server', (t) => {
  for (const url of [
    'https://evil.example',
    'http://api.github.com',
    'https://api.github.com.evil.example',
    'https://api.github.com@evil.example',
    'http://127.0.0.1.evil.example',
    'http://127.0.0.1@evil.example',
    'not a url',
    'file:///etc/passwd',
  ]) {
    assert.throws(createWith(t, url), /usedby only works with/, url);
  }
});

test('GitHub itself and a server on this machine are fine', (t) => {
  for (const url of [
    '',
    'https://api.github.com',
    'https://api.github.com/',
    'http://127.0.0.1:8080',
  ]) {
    assert.doesNotThrow(createWith(t, url), url);
  }
});
