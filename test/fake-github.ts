import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';

export interface FakeRepo {
  /** Answer a lookup by id with FORBIDDEN, as for an organization's single sign-on. */
  refused?: boolean;
  archived?: boolean;
  /** Listed by GraphQL only, as GitHub does for forks in other people's accounts. */
  graphqlOnly?: boolean;
  files: Record<string, string>;
  name: string;
  pushedAt: string;
  /** Answer the file list with this status. */
  treeStatus?: number;
}

const requestSchema = z.object({
  query: z.string(),
  variables: z.object({ ids: z.array(z.string()).optional() }),
});

const send = (
  response: ServerResponse,
  status: number,
  json: string,
  headers: Record<string, string> = {},
) => {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(json);
};

/** A GitHub with just the calls usedby makes. `repos` may change between syncs. */
export const startFakeGitHub = async (repos: Array<FakeRepo>) => {
  const requests: Array<string> = [];
  const state: {
    failBlob: string | null;
    failGraphqlAbove: number;
    login: string;
    pageSize: number;
    /** What is left of the hourly limit, said with every REST answer; null says nothing. */
    quota: { limit: number; remaining: number; resetInMinutes: number } | null;
  } = { failBlob: null, failGraphqlAbove: Infinity, login: 'ada', pageSize: 2, quota: null };

  const find = (id: string) => repos.find(({ name }) => `id:${name}` === id);

  const answerGraphql = (body: string): string | null => {
    const { query, variables } = requestSchema.parse(JSON.parse(body));
    if (query.includes('viewer')) {
      requests.push('graphql list');
      return JSON.stringify({
        data: {
          viewer: {
            repositories: {
              nodes: repos.map(({ name }) => ({ id: `id:${name}`, nameWithOwner: name })),
              pageInfo: { endCursor: null, hasNextPage: false },
            },
          },
        },
      });
    }
    if (query.includes('nodes(')) {
      const nodes = (variables.ids ?? []).map((id) => {
        const repo = find(id);
        return repo === undefined || repo.refused === true
          ? null
          : {
              defaultBranchRef: { name: 'main' },
              id,
              isArchived: false,
              isFork: true,
              isPrivate: true,
              nameWithOwner: repo.name,
              pushedAt: repo.pushedAt,
            };
      });
      return JSON.stringify({
        data: { nodes },
        errors: nodes.flatMap((node, index) =>
          node === null
            ? [
                {
                  message: 'no',
                  path: ['nodes', index],
                  type:
                    find(variables.ids?.[index] ?? '')?.refused === true
                      ? 'FORBIDDEN'
                      : 'NOT_FOUND',
                },
              ]
            : [],
        ),
      });
    }
    const blobs = [...query.matchAll(/(b\d+): node\(id: "id:([^"]+)"\).*?oid: "sha:([^"]+)"/g)];
    requests.push(`graphql blobs ${blobs.length}`);
    if (
      blobs.length > state.failGraphqlAbove ||
      (state.failBlob !== null && query.includes(`"${state.failBlob}"`))
    ) {
      return null;
    }
    const data: Record<string, { object: { isTruncated: boolean; text: string | null } }> = {};
    for (const [, alias = '', , sha = ''] of blobs) {
      const [owner, path = ''] = sha.split('|');
      const text = find(`id:${owner}`)?.files[path] ?? null;
      data[alias] = { object: { isTruncated: false, text } };
    }
    return JSON.stringify({ data });
  };

  /** Ids of the organizations that single sign-on hides, as in GitHub's header: "21,22". */
  const sso = { hiddenOrgs: '' };

  const server = createServer((request, response) => {
    void (async () => {
      let body = '';
      for await (const part of request) {
        body += String(part);
      }
      const url = new URL(request.url ?? '', 'http://fake');
      if (state.quota !== null && url.pathname !== '/graphql') {
        const { limit, remaining, resetInMinutes } = state.quota;
        response.setHeader('x-ratelimit-limit', limit);
        response.setHeader('x-ratelimit-remaining', remaining);
        response.setHeader(
          'x-ratelimit-reset',
          Math.floor(Date.now() / 1000) + resetInMinutes * 60,
        );
      }
      if (request.headers.authorization !== 'Bearer good') {
        send(response, 401, '{"message":"Bad credentials"}');
        return;
      }
      if (url.pathname === '/user') {
        send(response, 200, JSON.stringify({ login: state.login }));
        return;
      }
      if (url.pathname === '/user/repos') {
        const page = Number(url.searchParams.get('page'));
        const listed = repos.filter(({ graphqlOnly }) => graphqlOnly !== true);
        const pages = Math.max(1, Math.ceil(listed.length / state.pageSize));
        send(
          response,
          200,
          JSON.stringify(
            listed.slice((page - 1) * state.pageSize, page * state.pageSize).map((repo) => ({
              archived: repo.archived ?? false,
              default_branch: 'main',
              fork: false,
              full_name: repo.name,
              node_id: `id:${repo.name}`,
              private: true,
              pushed_at: repo.pushedAt,
            })),
          ),
          {
            ...(pages > 1 && {
              link: `<http://fake/user/repos?per_page=2&page=${pages}>; rel="last"`,
            }),
            ...(sso.hiddenOrgs !== '' && {
              'x-github-sso': `partial-results; organizations=${sso.hiddenOrgs}`,
            }),
          },
        );
        return;
      }
      if (url.pathname === '/organizations/21') {
        send(response, 200, '{"login":"Acme"}');
        return;
      }
      if (url.pathname === '/graphql') {
        const answer = answerGraphql(body);
        send(response, answer === null ? 403 : 200, answer ?? '{"message":"too much"}');
        return;
      }
      const name = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/main$/.exec(url.pathname)?.[1];
      const repo = repos.find((candidate) => candidate.name === name);
      requests.push(`tree ${name}`);
      if (repo === undefined || repo.treeStatus !== undefined) {
        send(response, repo?.treeStatus ?? 404, '{"message":"no tree"}');
        return;
      }
      send(
        response,
        200,
        JSON.stringify({
          tree: Object.entries(repo.files).map(([path, text]) => ({
            path,
            sha: `sha:${repo.name}|${path}`,
            size: text.length,
            type: 'blob',
          })),
          truncated: false,
        }),
      );
    })();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  // SAFETY: a server listening on a TCP port has an AddressInfo address.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const { port } = server.address() as AddressInfo;

  return {
    close: () => {
      server.closeAllConnections();
      server.close();
    },
    requests,
    sso,
    state,
    url: `http://127.0.0.1:${port}`,
  };
};
