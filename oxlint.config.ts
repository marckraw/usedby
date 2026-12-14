import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [...cloudflare.ignorePatterns, 'dist/**'],
  overrides: [
    {
      files: ['test/**'],
      rules: {
        // node:test waits for the tests a file registers; nothing has to await them.
        'typescript/no-floating-promises': [
          'error',
          { allowForKnownSafeCalls: [{ from: 'package', name: 'test', package: 'node:test' }] },
        ],
      },
    },
  ],
});
