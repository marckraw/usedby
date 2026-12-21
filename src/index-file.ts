import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { messageOf, UserError } from './errors.ts';
import { xdgFolder } from './xdg.ts';

const npmManifestSchema = z.object({
  path: z.string(),
  ranges: z.record(z.string(), z.string()),
});

const projectUseSchema = z.object({
  /** The file that declares the version, or null when nothing does. */
  from: z.string().nullable(),
  /** The file that shows the repository uses the project. */
  path: z.string(),
  project: z.string(),
  version: z.string().nullable(),
});

const repoSchema = z.object({
  archived: z.boolean(),
  branch: z.string(),
  fork: z.boolean(),
  /** GitHub's node id. */
  id: z.string(),
  name: z.string(),
  npm: z.array(npmManifestSchema),
  private: z.boolean(),
  pushedAt: z.string().nullable(),
  uses: z.array(projectUseSchema),
  /** Why the record is incomplete, when it is. */
  warnings: z.array(z.string()),
});

const indexSchema = z.object({
  /** The project definitions the index was built with. */
  definitions: z.string(),
  /** Organizations whose repositories are missing: the token is not authorized for their single sign-on. */
  hiddenOrgs: z.array(z.string()).optional(),
  login: z.string(),
  /**
   * How package.json files were read. Before 2, `catalog:` and `npm:` ranges were kept as written:
   * the next sync reads the repositories that have one again.
   */
  reader: z.number().optional(),
  repos: z.array(repoSchema),
  schema: z.literal(1),
  syncedAt: z.string(),
  /** Repositories the last sync could not read. An older record of them may be in `repos`. */
  unread: z.array(z.object({ name: z.string(), reason: z.string() })),
});

/** See `reader` in the index. */
export const READER = 2;

export type Index = z.infer<typeof indexSchema>;
export type IndexedRepo = z.infer<typeof repoSchema>;
export type NpmManifest = z.infer<typeof npmManifestSchema>;
export type ProjectUse = z.infer<typeof projectUseSchema>;

export const indexPath = (): string =>
  join(xdgFolder(process.env['XDG_CACHE_HOME'], join(homedir(), '.cache')), 'usedby', 'index.json');

/** The index, or null when there is none or another version of usedby wrote it. */
export const readIndex = async (path = indexPath()): Promise<Index | null> => {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw new UserError(`cannot read ${path}: ${messageOf(error)}`);
  }
  try {
    return indexSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
};

/**
 * Replaces the index in one step. Only its owner can read it or list its folder: it names private
 * repositories.
 */
export const writeIndex = async (index: Index, path = indexPath()): Promise<void> => {
  const folder = dirname(path);
  await mkdir(folder, { mode: 0o700, recursive: true });
  // An earlier version may have made the folder, open to others.
  await chmod(folder, 0o700);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(index), { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw new UserError(`cannot write ${path}: ${messageOf(error)}`);
  }
};
