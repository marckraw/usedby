import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { TestContext } from 'node:test';

/**
 * Puts a shell script in the place of the GitHub CLI for one test, with no token in the environment.
 *
 * It changes process.env in place. When process.env is replaced by another object, Linux still looks
 * for `gh` in the old PATH, and finds the real one.
 */
export const useFakeGh = async (t: TestContext, script: string): Promise<void> => {
  const folder = await mkdtemp(join(tmpdir(), 'usedby-'));
  const before = { ...process.env };
  t.after(async () => {
    Object.assign(process.env, before);
    await rm(folder, { force: true, recursive: true });
  });
  await writeFile(join(folder, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  delete process.env['GH_TOKEN'];
  delete process.env['GITHUB_TOKEN'];
  process.env['PATH'] = `${folder}${delimiter}${before['PATH']}`;
};
