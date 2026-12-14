import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const REPOS = 400;

test('a sync that fails ends there, and makes no more requests', async (t) => {
  let trees = 0;
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '', 'http://fake');
    const answers: Record<string, string> = {
      '/graphql': JSON.stringify({
        data: {
          viewer: {
            repositories: { nodes: [], pageInfo: { endCursor: null, hasNextPage: false } },
          },
        },
      }),
      '/user': '{"login":"ada"}',
      '/user/repos': JSON.stringify(
        Array.from({ length: searchParams.get('page') === '1' ? REPOS : 0 }, (_, index) => ({
          archived: false,
          default_branch: 'main',
          fork: false,
          full_name: `ada/r${index}`,
          node_id: `id:${index}`,
          private: true,
          pushed_at: 'a',
        })),
      ),
    };
    const answer = answers[pathname];
    if (answer === undefined) {
      trees += 1;
      // The token is refused from here on, and each answer takes a while.
      setTimeout(() => {
        response.writeHead(401).end('{"message":"Bad credentials"}');
      }, 50);
      return;
    }
    response.end(answer);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const home = await mkdtemp(join(tmpdir(), 'usedby-'));
  t.after(async () => {
    server.close();
    await rm(home, { force: true, recursive: true });
  });
  // SAFETY: a server listening on a TCP port has an AddressInfo address.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const { port } = server.address() as AddressInfo;

  const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      [join(import.meta.dirname, '../src/cli.ts'), 'sync'],
      {
        env: {
          GH_TOKEN: 'good',
          GITHUB_API_URL: `http://127.0.0.1:${port}`,
          PATH: process.env['PATH'],
          XDG_CACHE_HOME: home,
          XDG_CONFIG_HOME: home,
        },
      },
      (_error, _stdout, text) => {
        resolve({ code: child.exitCode, stderr: text });
      },
    );
  });
  assert.equal(code, 2);
  assert.match(stderr, /GitHub refused the token/);
  assert.ok(trees < REPOS / 2, `${trees} requests`);
});
