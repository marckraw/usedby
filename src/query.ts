import { isBelow } from './definitions.ts';
import type { Definition, Definitions } from './definitions.ts';
import { UserError } from './errors.ts';
import type { Index, IndexedRepo } from './index-file.ts';

export interface Usage {
  archived: boolean;
  fork: boolean;
  /** The file that declares the version, or null when nothing does. */
  from: string | null;
  /** The file that shows the repository uses the project. */
  path: string;
  private: boolean;
  pushedAt: string | null;
  repo: string;
  version: string | null;
}

const NPM_PREFIX = 'npm:';
const OWN_ACCOUNT = '@me';
const SSO_HELP =
  'https://docs.github.com/en/enterprise-cloud@latest/authentication/authenticating-with-single-sign-on/authorizing-a-personal-access-token-for-use-with-single-sign-on';

/** The names --org stands for: `@me` is the account the index was read with. */
export const resolveOrgs = (index: Index, orgs: ReadonlyArray<string>): Array<string> =>
  orgs.map((org) => (org === OWN_ACCOUNT ? index.login : org));

export const ownerOf = (repo: string): string => repo.slice(0, repo.indexOf('/'));

/** Why these organizations are missing, and what to do about it. */
export const explainHidden = (orgs: ReadonlyArray<string>): string =>
  `${orgs.join(', ')}: no repositories, because your token is not authorized for the organization's single sign-on. See ${SSO_HELP}`;

/**
 * The index with only the repositories of these organizations or accounts, in any letter case; all
 * of them when none is named. A name that owns nothing in the index is refused: answering "nobody
 * uses it" to a typo would be wrong.
 */
export const limitToOrgs = (index: Index, orgs: ReadonlyArray<string>): Index => {
  if (orgs.length === 0) {
    return index;
  }

  const known = new Map(
    [...index.repos, ...index.unread].map(({ name }) => [
      ownerOf(name).toLowerCase(),
      ownerOf(name),
    ]),
  );
  const wanted = new Set(orgs.map((org) => org.toLowerCase()));
  const unknown = [...wanted].filter((org) => !known.has(org));
  const hidden = (index.hiddenOrgs ?? []).filter((org) => wanted.has(org.toLowerCase()));
  if (hidden.length > 0) {
    throw new UserError(explainHidden(hidden));
  }
  if (unknown.length > 0) {
    throw new UserError(
      `no repositories of ${unknown.join(', ')} in the index. It has: ${[...known.values()].toSorted((a, b) => a.localeCompare(b)).join(', ')}`,
    );
  }

  const isWanted = ({ name }: { name: string }): boolean => wanted.has(ownerOf(name).toLowerCase());
  return {
    ...index,
    hiddenOrgs: [],
    repos: index.repos.filter(isWanted),
    unread: index.unread.filter(isWanted),
  };
};

const numbers = (version: string | null): Array<number> =>
  /\d+(?:\.\d+)*/
    .exec(version ?? '')?.[0]
    .split('.')
    .map(Number) ?? [];

/** Newest first, by the first three numbers in each; a version without numbers sorts last. */
export const compareVersions = (a: string | null, b: string | null): number => {
  const left = numbers(a);
  const right = numbers(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = (right[index] ?? -1) - (left[index] ?? -1);
    if (difference !== 0) {
      return difference;
    }
  }
  return (a ?? '').localeCompare(b ?? '');
};

type Use = Pick<Usage, 'from' | 'path' | 'version'>;

const packageUses = (
  repo: IndexedRepo,
  name: string,
  ignoreFolders: ReadonlyArray<string> = [],
): Array<Use> =>
  repo.npm.flatMap(({ path, ranges }) =>
    Object.hasOwn(ranges, name) && !isBelow(path, ignoreFolders)
      ? [{ from: path, path, version: ranges[name] ?? null }]
      : [],
  );

/**
 * A repository that names the definition's npm package, outside its ignored folders, is counted by
 * those package.json files alone.
 */
const usesIn = (
  repo: IndexedRepo,
  project: string,
  definition: Definition | undefined,
): Array<Use> => {
  if (definition === undefined) {
    return packageUses(
      repo,
      project.startsWith(NPM_PREFIX) ? project.slice(NPM_PREFIX.length) : project,
    );
  }
  const fromPackages =
    definition.npm === undefined ? [] : packageUses(repo, definition.npm, definition.ignoreFolders);
  return fromPackages.length > 0
    ? fromPackages
    : repo.uses.filter((use) => use.project === project);
};

/**
 * Every place that uses the project, newest version first. A defined project wins over an npm
 * package of the same name; `npm:<name>` asks for the package.
 */
export const findUsages = (index: Index, project: string, definitions: Definitions): Array<Usage> =>
  index.repos
    .flatMap((repo) =>
      usesIn(repo, project, definitions.get(project)).map(({ from, path, version }) => ({
        archived: repo.archived,
        fork: repo.fork,
        from,
        path,
        private: repo.private,
        pushedAt: repo.pushedAt,
        repo: repo.name,
        version,
      })),
    )
    .toSorted(
      (a, b) =>
        compareVersions(a.version, b.version) ||
        a.repo.localeCompare(b.repo) ||
        a.path.localeCompare(b.path),
    );
