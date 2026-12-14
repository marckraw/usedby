import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { messageOf, UserError } from './errors.ts';
import { createLimiter } from './limiter.ts';
import { readQuota } from './quota.ts';
import type { Quota } from './quota.ts';

const ATTEMPTS = 4;
const LONGEST_WAIT_MS = 120_000;
const TIMEOUT_MS = 60_000;
/** Long enough to answer a keychain prompt. */
const GH_TIMEOUT_MS = 30_000;

/** GitHub answered, but not with what was asked for. */
export class GitHubError extends UserError {
  override name = 'GitHubError';
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface GitHub {
  graphql<T>(
    query: string,
    variables: GraphqlVariables,
    data: z.ZodType<T>,
  ): Promise<GraphqlResult<T>>;
  /** The hourly limit for `rest`, as its last answer said it; null before one did. */
  quota(): Quota | null;
  rest<T>(path: string, body: z.ZodType<T>): Promise<RestResult<T>>;
}

export type GraphqlVariables = Readonly<Record<string, string | ReadonlyArray<string> | null>>;

export interface GraphqlResult<T> {
  data: T;
  /** The errors GitHub returned next to the data: their type, such as NOT_FOUND, and the item they are about. */
  errors: Array<{ item: number | null; type: string }>;
}

export interface RestResult<T> {
  body: T;
  /** Organizations left out of the answer, because the token is not authorized for their single sign-on. */
  hiddenOrgIds: Array<string>;
  link: string | null;
}

/** The token as it goes in a header. A bad one is refused here: fetch would print it in its error. */
export const cleanToken = (token: string): string => {
  const clean = token.trim();
  if (!/^[\u0021-\u007E]+$/.test(clean)) {
    throw new UserError(
      'the GitHub token has a space, a line break or another character no token has: copy it again, or run "gh auth login"',
    );
  }
  return clean;
};

const errorBodySchema = z.object({ message: z.string() });

const graphqlErrorsSchema = z.object({
  errors: z
    .array(
      z.object({
        message: z.string(),
        path: z.array(z.union([z.string(), z.number()])).optional(),
        type: z.string().optional(),
      }),
    )
    .optional(),
});

/** The token the environment names, or the one the GitHub CLI is signed in with. */
export const findToken = async (timeout = GH_TIMEOUT_MS): Promise<string> => {
  const fromEnvironment = process.env['GH_TOKEN'] || process.env['GITHUB_TOKEN'];
  if (fromEnvironment) {
    return fromEnvironment;
  }
  try {
    const { stdout } = await promisify(execFile)(
      'gh',
      ['auth', 'token', '--hostname', 'github.com'],
      { timeout },
    );
    if (stdout.trim() !== '') {
      return stdout.trim();
    }
  } catch (error) {
    if (error instanceof Error && 'killed' in error && error.killed === true) {
      throw new UserError(
        `the GitHub CLI gave no token within ${timeout / 1000} seconds: try "gh auth token", or set GH_TOKEN`,
      );
    }
    // Not installed or not signed in: the message below covers both.
  }
  throw new UserError('no GitHub token: run "gh auth login", or set GH_TOKEN');
};

/** The organizations an X-GitHub-SSO header says were left out. */
export const hiddenOrgIds = (header: string | null): Array<string> =>
  /^partial-results;\s*organizations=([\d,]+)/.exec(header ?? '')?.[1]?.split(',') ?? [];

/** How long GitHub asks to wait, or null when the response is not about a rate limit. */
export const rateLimitWait = (status: number, headers: Headers, now: number): number | null => {
  if (status !== 403 && status !== 429) {
    return null;
  }
  const retryAfter = Number(headers.get('retry-after') ?? Number.NaN);
  if (Number.isFinite(retryAfter)) {
    return retryAfter * 1000;
  }
  if (headers.get('x-ratelimit-remaining') === '0') {
    return Math.max(0, Number(headers.get('x-ratelimit-reset') ?? 0) * 1000 - now);
  }
  return status === 429 ? 60_000 : null;
};

const GITHUB_API = 'https://api.github.com';

/**
 * Where requests go, and the token with them: GitHub, or a server on this machine for the tests.
 * Anything else in GITHUB_API_URL is refused, so it cannot send the token elsewhere.
 */
export const checkApiUrl = (value: string | undefined): string => {
  const origin = URL.parse(value || GITHUB_API)?.origin;
  if (
    origin === undefined ||
    !(origin === GITHUB_API || /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin))
  ) {
    throw new UserError(
      `GITHUB_API_URL is ${JSON.stringify(value)}, but usedby only works with ${GITHUB_API}: unset it`,
    );
  }
  return origin;
};

const parseText = <T>(text: string, schema: z.ZodType<T>, what: string): T => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new GitHubError(502, `GitHub did not answer ${what} with JSON`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new GitHubError(
      502,
      `GitHub answered ${what} unexpectedly: ${parsed.error.issues[0]?.message}`,
    );
  }
  return parsed.data;
};

export const createGitHub = (
  token: string,
  baseUrl = checkApiUrl(process.env['GITHUB_API_URL']),
): GitHub => {
  // GitHub allows 900 REST points and 2,000 GraphQL points a minute, and 100 requests at once
  // between them. Staying under leaves room for the user's other tools.
  const rest = createLimiter({ concurrency: 50, perWindow: 800, windowMs: 60_000 });
  const graphql = createLimiter({ concurrency: 10, perWindow: 1000, windowMs: 60_000 });
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${cleanToken(token)}`,
    'user-agent': 'usedby',
    'x-github-api-version': '2022-11-28',
  };

  let quota: Quota | null = null;

  const send = async (
    path: string,
    init: RequestInit,
  ): Promise<{ headers: Headers; link: string | null; sso: string | null; text: string }> => {
    for (let attempt = 1; ; attempt += 1) {
      let response: Response;
      let text: string;
      try {
        response = await fetch(`${baseUrl}/${path}`, {
          ...init,
          headers,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        text = await response.text();
      } catch (error) {
        if (attempt === ATTEMPTS) {
          const cause = error instanceof Error && error.cause ? ` (${messageOf(error.cause)})` : '';
          throw new UserError(`cannot reach GitHub: ${messageOf(error)}${cause}`);
        }
        await sleep(500 * 2 ** attempt);
        continue;
      }

      if (response.ok) {
        return {
          headers: response.headers,
          link: response.headers.get('link'),
          sso: response.headers.get('x-github-sso'),
          text,
        };
      }
      if (response.status === 401) {
        throw new UserError('GitHub refused the token: run "gh auth login", or check GH_TOKEN');
      }

      const wait = rateLimitWait(response.status, response.headers, Date.now());
      if (wait !== null && (wait > LONGEST_WAIT_MS || attempt === ATTEMPTS)) {
        throw new UserError(
          `GitHub's rate limit is used up: try again in ${Math.ceil(wait / 60_000)} minute(s)`,
        );
      }
      if (attempt < ATTEMPTS && (wait !== null || response.status >= 500)) {
        await sleep(wait ?? 500 * 2 ** attempt);
        continue;
      }

      let message = response.statusText;
      try {
        message = errorBodySchema.parse(JSON.parse(text)).message;
      } catch {
        // Not GitHub's JSON, such as a proxy's error page: the status text will do.
      }
      throw new GitHubError(response.status, `${response.status} ${message}`);
    }
  };

  return {
    graphql: (query, variables, data) =>
      graphql(async () => {
        const { text } = await send('graphql', {
          body: JSON.stringify({ query, variables }),
          method: 'POST',
        });
        const errors = parseText(text, graphqlErrorsSchema, 'a query').errors ?? [];
        const result = z.object({ data }).safeParse(JSON.parse(text));
        if (!result.success) {
          throw new GitHubError(502, errors[0]?.message ?? 'GitHub answered a query unexpectedly');
        }
        return {
          data: result.data.data,
          errors: errors.map(({ message, path, type }) => ({
            item: path?.find((part) => typeof part === 'number') ?? null,
            type: type ?? message,
          })),
        };
      }),
    quota: () => quota,
    rest: (path, body) =>
      rest(async () => {
        const { headers: answered, link, sso, text } = await send(path, {});
        // GitHub's /rate_limit can say that nothing is used while it refuses requests.
        quota = readQuota(answered) ?? quota;
        return {
          body: parseText(text, body, path.split('?')[0] ?? path),
          hiddenOrgIds: hiddenOrgIds(sso),
          link,
        };
      }),
  };
};
