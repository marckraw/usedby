import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Definitions } from './definitions.ts';
import { messageOf, UserError } from './errors.ts';
import { catalogPaths, extract, wantedPaths } from './extract.ts';
import { GitHubError } from './github.ts';
import type { GitHub } from './github.ts';
import { READER } from './index-file.ts';
import type { Index, IndexedRepo } from './index-file.ts';
import { ownerOf } from './query.ts';
import { checkQuota } from './quota.ts';

const BLOBS_PER_QUERY = 50;
const IDS_PER_QUERY = 100;
/** With this many unreadable files, the problem is not in the files. */
const MOST_FAILED_BLOBS = 25;
/** What one repository's files may add up to. The 9,000 package.json of DefinitelyTyped have 4.4 MB. */
const MOST_MB_PER_REPO = 20;
const REPOS_PER_PAGE = 100;

type ListedRepo = Omit<IndexedRepo, 'npm' | 'uses' | 'warnings'>;

interface TreeFile {
  /** Content hash. */
  sha: string;
  /** In bytes. */
  size: number;
}

interface Tree {
  files: Map<string, TreeFile>;
  truncated: boolean;
}

export interface SyncStats {
  /** Repositories whose files were read. */
  read: number;
  removed: number;
  total: number;
}

export interface SyncOptions {
  definitions: Definitions;
  /** Sync also when it leaves little of GitHub's hourly limit. */
  force?: boolean;
  /** Read every repository, also those with no push since the last sync. */
  full: boolean;
  github: GitHub;
  /** Organizations and accounts to leave out, in any letter case. */
  ignoreOrgs?: ReadonlyArray<string>;
  now: Date;
  onProgress: (message: string) => void;
  previous: Index | null;
}

const restRepoSchema = z
  .object({
    archived: z.boolean(),
    default_branch: z.string(),
    fork: z.boolean(),
    full_name: z.string(),
    node_id: z.string(),
    private: z.boolean(),
    pushed_at: z.string().nullable(),
  })
  .transform((repo) => ({
    archived: repo.archived,
    branch: repo.default_branch,
    fork: repo.fork,
    id: repo.node_id,
    name: repo.full_name,
    private: repo.private,
    pushedAt: repo.pushed_at,
  }));

const graphqlRepoSchema = z
  .object({
    defaultBranchRef: z.object({ name: z.string() }).nullable(),
    id: z.string(),
    isArchived: z.boolean(),
    isFork: z.boolean(),
    isPrivate: z.boolean(),
    nameWithOwner: z.string(),
    pushedAt: z.string().nullable(),
  })
  .transform((repo) => ({
    archived: repo.isArchived,
    branch: repo.defaultBranchRef?.name ?? '',
    fork: repo.isFork,
    id: repo.id,
    name: repo.nameWithOwner,
    private: repo.isPrivate,
    pushedAt: repo.pushedAt,
  }));

const REPO_FIELDS =
  'id nameWithOwner isArchived isFork isPrivate pushedAt defaultBranchRef { name }';

const chunk = <T>(items: ReadonlyArray<T>, size: number): Array<Array<T>> =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

/** The number of pages a Link header announces. */
export const lastPage = (link: string | null): number =>
  Number(/[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link ?? '')?.[1] ?? 1);

const readOrgName = async (github: GitHub, id: string): Promise<string> => {
  try {
    const { body } = await github.rest(`organizations/${id}`, z.object({ login: z.string() }));
    return body.login;
  } catch (error) {
    if (error instanceof GitHubError) {
      return `organization ${id}`;
    }
    throw error;
  }
};

/** Asks for as many pages as the last sync had at once, and for any more when the first page names them. */
const listWithRest = async (
  github: GitHub,
  expected: number,
): Promise<{ hiddenOrgs: Array<string>; listed: Array<ListedRepo> }> => {
  const readPages = (from: number, to: number) =>
    Promise.all(
      Array.from({ length: Math.max(0, to - from + 1) }, (_, index) =>
        github.rest(
          `user/repos?per_page=${REPOS_PER_PAGE}&affiliation=owner,collaborator,organization_member&sort=full_name&page=${from + index}`,
          z.array(restRepoSchema),
        ),
      ),
    );
  const guess = Math.max(1, Math.ceil(expected / REPOS_PER_PAGE));
  const pages = await readPages(1, guess);
  const more = await readPages(guess + 1, lastPage(pages[0]?.link ?? null));
  const all = [...pages, ...more];
  const hidden = new Set(all.flatMap(({ hiddenOrgIds }) => hiddenOrgIds));
  return {
    hiddenOrgs: await Promise.all([...hidden].map((id) => readOrgName(github, id))),
    listed: all.flatMap(({ body }) => body),
  };
};

const idPageSchema = z.object({
  viewer: z.object({
    repositories: z.object({
      nodes: z.array(z.object({ id: z.string(), nameWithOwner: z.string() })),
      pageInfo: z.object({ endCursor: z.string().nullable(), hasNextPage: z.boolean() }),
    }),
  }),
});

const listIdPage = async (github: GitHub, after: string | null) => {
  const { data } = await github.graphql(
    `query ($after: String) { viewer { repositories(first: 100, after: $after,
      affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER],
      ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]
    ) { pageInfo { hasNextPage endCursor } nodes { id nameWithOwner } } } }`,
    { after },
    idPageSchema,
  );
  return data.viewer.repositories;
};

/** The names and ids GraphQL lists. Slower than REST, but it also has forks in other people's accounts. */
const listIdsWithGraphql = async (github: GitHub): Promise<Map<string, string>> => {
  const ids = new Map<string, string>();
  let after: string | null = null;
  for (;;) {
    const { nodes, pageInfo } = await listIdPage(github, after);
    for (const { id, nameWithOwner } of nodes) {
      ids.set(nameWithOwner, id);
    }
    if (!pageInfo.hasNextPage) {
      return ids;
    }
    after = pageInfo.endCursor;
  }
};

/** The repositories with these ids that still exist, and the ids GitHub refuses this token. */
const listById = async (
  github: GitHub,
  ids: ReadonlyArray<string>,
): Promise<{ refused: Set<string>; repos: Array<ListedRepo> }> => {
  const refused = new Set<string>();
  const batches = await Promise.all(
    chunk(ids, IDS_PER_QUERY).map(async (batch) => {
      const { data, errors } = await github.graphql(
        `query ($ids: [ID!]!) { nodes(ids: $ids) { ... on Repository { ${REPO_FIELDS} } } }`,
        { ids: batch },
        z.object({ nodes: z.array(graphqlRepoSchema.nullable()) }),
      );
      for (const { item, type } of errors) {
        const id = batch[item ?? -1];
        if (type === 'FORBIDDEN' && id !== undefined) {
          refused.add(id);
        } else if (type !== 'NOT_FOUND') {
          throw new UserError(`GitHub could not list every repository: ${type}`);
        }
      }
      return data.nodes;
    }),
  );
  return { refused, repos: batches.flat().flatMap((repo) => (repo === null ? [] : [repo])) };
};

const treeSchema = z.object({
  tree: z.array(
    z.object({
      path: z.string(),
      sha: z.string().nullish(),
      size: z.number().optional(),
      type: z.string(),
    }),
  ),
  truncated: z.boolean(),
});

const readTree = async (github: GitHub, repo: ListedRepo): Promise<Tree> => {
  const files = new Map<string, TreeFile>();
  if (repo.branch === '') {
    return { files, truncated: false };
  }
  try {
    const { body } = await github.rest(
      `repos/${repo.name}/git/trees/${encodeURIComponent(repo.branch)}?recursive=1`,
      treeSchema,
    );
    for (const { path, sha, size, type } of body.tree) {
      if (type === 'blob' && sha) {
        files.set(path, { sha, size: size ?? 0 });
      }
    }
    return { files, truncated: body.truncated };
  } catch (error) {
    // 409 is GitHub's answer for a repository without commits.
    if (error instanceof GitHubError && error.status === 409) {
      return { files, truncated: false };
    }
    throw error;
  }
};

interface Choice {
  /** What the chosen files add up to, in bytes. */
  bytes: number;
  /** Hashes by path. */
  chosen: Map<string, string>;
  leftOut: number;
}

/** Adds the files to the choice, smallest first, as long as they fit. */
const addFiles = (choice: Choice, files: ReadonlyArray<{ path: string } & TreeFile>): void => {
  for (const { path, sha, size } of files.toSorted((a, b) => a.size - b.size)) {
    if (choice.bytes + size > MOST_MB_PER_REPO * 1_000_000) {
      choice.leftOut += 1;
    } else {
      choice.bytes += size;
      choice.chosen.set(path, sha);
    }
  }
};

/**
 * The hashes of the files to read, by path, and how many are left out because all of them together
 * are too large to hold. The smallest go first, so a huge one does not take the place of the rest.
 */
const chooseFiles = (definitions: Definitions, { files }: Tree): Choice => {
  const wanted = [...wantedPaths(definitions, [...files.keys()])].flatMap((path) => {
    const file = files.get(path);
    return file === undefined ? [] : [{ path, ...file }];
  });
  const choice: Choice = { bytes: 0, chosen: new Map(), leftOut: 0 };
  addFiles(choice, wanted);
  return choice;
};

/**
 * Adds the catalog files that a `catalog:` range in the package.json files read may come from.
 * Repositories without one get nothing more to read.
 */
const chooseCatalogFiles = (
  { files }: Tree,
  choice: Choice,
  texts: ReadonlyMap<string, string>,
): Array<string> => {
  const read = new Map(
    [...choice.chosen].flatMap(([path, sha]) => {
      const text = texts.get(sha);
      return text === undefined ? [] : [[path, text] as const];
    }),
  );
  const more = [...catalogPaths([...files.keys()], read)].flatMap((path) => {
    const file = files.get(path);
    return file === undefined || choice.chosen.has(path) ? [] : [{ path, ...file }];
  });
  addFiles(choice, more);
  return more.flatMap(({ path }) => choice.chosen.get(path) ?? []);
};

const blobSchema = z.object({
  object: z.object({ isTruncated: z.boolean(), text: z.string().nullable() }).nullish(),
});

interface Blob {
  repoId: string;
  sha: string;
}

/**
 * The text of each blob by hash, and why the request for a blob failed. One GitHub answers for but
 * cannot give as text is in neither.
 */
const readBlobs = async (
  github: GitHub,
  blobs: ReadonlyArray<Blob>,
  onRead: (count: number) => void,
): Promise<{ failed: Map<string, string>; texts: Map<string, string> }> => {
  const failed = new Map<string, string>();
  const texts = new Map<string, string>();

  const read = async (batch: ReadonlyArray<Blob>): Promise<void> => {
    const fields = batch.map(
      ({ repoId, sha }, index) =>
        `b${index}: node(id: ${JSON.stringify(repoId)}) { ... on Repository { object(oid: ${JSON.stringify(sha)}) { ... on Blob { text isTruncated } } } }`,
    );
    try {
      const { data } = await github.graphql(
        `{ ${fields.join('\n')} }`,
        {},
        z.record(z.string(), blobSchema.nullable()),
      );
      for (const [index, { sha }] of batch.entries()) {
        const blob = data[`b${index}`]?.object;
        if (blob && !blob.isTruncated && blob.text !== null) {
          texts.set(sha, blob.text);
        }
      }
      onRead(batch.length);
    } catch (error) {
      // GitHub gives up on a query that takes too long: ask for less at once.
      if (!(error instanceof GitHubError) || failed.size >= MOST_FAILED_BLOBS) {
        throw error;
      }
      const [only] = batch;
      if (batch.length === 1 && only !== undefined) {
        failed.set(only.sha, messageOf(error));
        onRead(1);
        return;
      }
      const middle = Math.ceil(batch.length / 2);
      await Promise.all([read(batch.slice(0, middle)), read(batch.slice(middle))]);
    }
  };

  await Promise.all(chunk(blobs, BLOBS_PER_QUERY).map(read));
  return { failed, texts };
};

/** Whether a record has a range an older usedby kept as written, and this one reads further. */
const keptAsWritten = ({ npm }: IndexedRepo): boolean =>
  npm.some(({ ranges }) =>
    Object.values(ranges).some((range) => range.startsWith('catalog:') || range.startsWith('npm:')),
  );

/** What decides the files a sync reads. `npm` is left out: it is answered from the package.json files read anyway. */
const hashDefinitions = (definitions: Definitions): string =>
  createHash('sha256')
    .update(JSON.stringify([...definitions].map(([name, { npm: _npm, ...read }]) => [name, read])))
    .digest('hex')
    .slice(0, 16);

/**
 * Brings the index up to date. Only repositories pushed to since the last sync are read, unless
 * there is nothing to build on: no index, another account's, or other project definitions.
 *
 * A repository that cannot be read keeps its old record and is named in `unread`. The next sync
 * tries it again.
 */
export const sync = async ({
  definitions,
  force = false,
  full,
  github,
  ignoreOrgs = [],
  now,
  onProgress,
  previous,
}: SyncOptions): Promise<{ index: Index; stats: SyncStats }> => {
  onProgress('Listing repositories');
  const definitionsHash = hashDefinitions(definitions);
  const ignored = new Set(ignoreOrgs.map((org) => org.toLowerCase()));
  const isWanted = (name: string): boolean => !ignored.has(ownerOf(name).toLowerCase());
  const [{ body: user }, { hiddenOrgs, listed: all }] = await Promise.all([
    github.rest('user', z.object({ login: z.string() })),
    listWithRest(github, previous?.repos.length ?? 0),
  ]);
  const base =
    previous?.login === user.login && previous.definitions === definitionsHash ? previous : null;
  const readAll = full || base === null;

  const listed = all.filter(({ name }) => isWanted(name));
  const ids = new Map(
    [
      ...(readAll
        ? await listIdsWithGraphql(github)
        : base.repos.map(({ id, name }) => [name, id] as const)),
    ].filter(([name]) => isWanted(name)),
  );
  const names = new Set(listed.map(({ name }) => name));
  const { refused, repos: others } = await listById(
    github,
    [...ids].flatMap(([name, id]) => (names.has(name) ? [] : [id])),
  );
  // A renamed repository is in both lists, with the same name by now.
  const found = [...listed, ...others.filter(({ name }) => !names.has(name) && isWanted(name))];
  // GitHub has them, but not for this token: what is known of them stays.
  const kept = (base?.repos ?? []).filter(({ id }) => refused.has(id));
  const repos = [...found, ...kept];

  // A new repository may have taken the name of one that is gone, whose record is not about it.
  const idNow = new Map(repos.map(({ id, name }) => [name, id]));
  const before = new Map(
    (base?.repos ?? [])
      .filter(({ id, name }) => (idNow.get(name) ?? id) === id)
      .map((repo) => [repo.name, repo]),
  );
  const retry = new Set((base?.unread ?? []).map(({ name }) => name));
  // An older usedby kept catalog: and npm: ranges as written: read those repositories once more.
  const stale = new Set(
    base?.reader === READER
      ? []
      : (base?.repos ?? []).filter(keptAsWritten).map(({ name }) => name),
  );
  const changed = found.filter((repo) => {
    const old = before.get(repo.name);
    return (
      readAll ||
      old === undefined ||
      old.pushedAt !== repo.pushedAt ||
      old.branch !== repo.branch ||
      retry.has(repo.name) ||
      stale.has(repo.name)
    );
  });

  // One request each. The files in them are read with GraphQL, which has a limit of its own.
  checkQuota({
    force,
    needed: changed.filter(({ branch }) => branch !== '').length,
    now,
    quota: github.quota(),
  });

  const unread = new Map<string, string>(
    [...ids].flatMap(([name, id]) =>
      refused.has(id) ? [[name, 'GitHub refuses this token (single sign-on)'] as const] : [],
    ),
  );
  const trees = new Map<string, Tree>();
  let treesRead = 0;
  await Promise.all(
    changed.map(async (repo) => {
      try {
        trees.set(repo.name, await readTree(github, repo));
      } catch (error) {
        if (!(error instanceof GitHubError)) {
          throw error;
        }
        unread.set(repo.name, messageOf(error));
      }
      treesRead += 1;
      onProgress(`Reading file lists: ${treesRead} of ${changed.length} repositories`);
    }),
  );

  const choices = new Map(
    [...trees].map(([name, tree]) => [name, chooseFiles(definitions, tree)] as const),
  );
  const blobsOf = (shas: (repo: ListedRepo) => Iterable<string>): Array<Blob> => {
    const blobs = new Map<string, Blob>();
    for (const repo of changed) {
      for (const sha of shas(repo)) {
        blobs.set(sha, { repoId: repo.id, sha });
      }
    }
    return [...blobs.values()];
  };
  const first = blobsOf((repo) => choices.get(repo.name)?.chosen.values() ?? []);
  let blobsRead = 0;
  const firstRead = await readBlobs(github, first, (count) => {
    blobsRead += count;
    onProgress(`Reading dependency files: ${blobsRead} of ${first.length}`);
  });

  // Catalogs are read only where a package.json names one, in one more round for all of them.
  const second = blobsOf((repo) => {
    const tree = trees.get(repo.name);
    const choice = choices.get(repo.name);
    return tree === undefined || choice === undefined
      ? []
      : chooseCatalogFiles(tree, choice, firstRead.texts);
  });
  let catalogsRead = 0;
  const secondRead =
    second.length === 0
      ? { failed: new Map<string, string>(), texts: new Map<string, string>() }
      : await readBlobs(github, second, (count) => {
          catalogsRead += count;
          onProgress(`Reading catalogs: ${catalogsRead} of ${second.length}`);
        });
  const failed = new Map([...firstRead.failed, ...secondRead.failed]);
  const texts = new Map([...firstRead.texts, ...secondRead.texts]);

  const fresh = new Map<string, IndexedRepo>();
  for (const repo of changed) {
    const tree = trees.get(repo.name);
    const choice = choices.get(repo.name);
    if (tree === undefined || choice === undefined) {
      continue;
    }
    const paths = [...tree.files.keys()];
    const failure = [...choice.chosen]
      .map(([path, sha]) => ({ path, reason: failed.get(sha) }))
      .find(({ reason }) => reason !== undefined);
    if (failure !== undefined) {
      unread.set(repo.name, `${failure.path}: ${failure.reason}`);
      continue;
    }
    const contents = new Map<string, string>();
    const warnings = tree.truncated ? ['GitHub cut the file list short'] : [];
    if (choice.leftOut > 0) {
      warnings.push(
        `${choice.leftOut} of its dependency files were not read: together they are over ${MOST_MB_PER_REPO} MB`,
      );
    }
    for (const [path, sha] of choice.chosen) {
      const text = texts.get(sha);
      if (text === undefined) {
        warnings.push(`${path} could not be read`);
      } else {
        contents.set(path, text);
      }
    }
    const { invalid, malformed, npm, uses } = extract(definitions, paths, contents);
    for (const path of invalid) {
      if (contents.has(path)) {
        warnings.push(`${path} is not valid JSON`);
      }
    }
    for (const path of malformed) {
      warnings.push(`${path} has a dependency that is not a name with a version`);
    }
    fresh.set(repo.name, { ...repo, npm, uses, warnings });
  }

  const records = repos.flatMap((repo) => {
    const record = fresh.get(repo.name);
    if (record !== undefined) {
      return [record];
    }
    const old = before.get(repo.name);
    // An unread repository keeps its old push time too: what is recorded is from back then.
    return old === undefined ? [] : [unread.has(repo.name) ? old : { ...old, ...repo }];
  });

  const current = new Set(repos.map(({ name }) => name));
  return {
    index: {
      definitions: definitionsHash,
      hiddenOrgs: hiddenOrgs.filter((org) => !ignored.has(org.toLowerCase())),
      login: user.login,
      repos: records.toSorted((a, b) => a.name.localeCompare(b.name)),
      reader: READER,
      schema: 1,
      syncedAt: now.toISOString(),
      unread: [...unread].map(([name, reason]) => ({ name, reason })),
    },
    stats: {
      read: fresh.size,
      removed: [...before.keys()].filter((name) => !current.has(name)).length,
      total: repos.length,
    },
  };
};
