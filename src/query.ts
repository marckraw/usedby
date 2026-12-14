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

const usesIn = (
  repo: IndexedRepo,
  project: string,
  isDefined: boolean,
): Array<Pick<Usage, 'from' | 'path' | 'version'>> => {
  if (isDefined) {
    return repo.uses.filter((use) => use.project === project);
  }
  const name = project.startsWith(NPM_PREFIX) ? project.slice(NPM_PREFIX.length) : project;
  return repo.npm.flatMap(({ path, ranges }) =>
    Object.hasOwn(ranges, name) ? [{ from: path, path, version: ranges[name] ?? null }] : [],
  );
};

/**
 * Every place that uses the project, newest version first. A defined project wins over an npm
 * package of the same name; `npm:<name>` asks for the package.
 */
export const findUsages = (
  index: Index,
  project: string,
  defined: ReadonlySet<string>,
): Array<Usage> =>
  index.repos
    .flatMap((repo) =>
      usesIn(repo, project, defined.has(project)).map(({ from, path, version }) => ({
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
