import { parse } from 'yaml';
import { z } from 'zod';

/**
 * Catalogs keep a dependency's range in one place for a whole workspace, and its package.json says
 * `catalog:` (the default catalog) or `catalog:<name>`. Each package manager keeps them elsewhere:
 *
 * - pnpm: `catalog` and `catalogs` in pnpm-workspace.yaml. Since pnpm 12, the default catalog may
 *   hold its packages under `catalog.entries`, next to settings.
 * - Yarn 4.10 and later: `catalog` and `catalogs` in .yarnrc.yml. `catalog:default` is the catalog
 *   named default under `catalogs`, not `catalog`.
 * - Bun: `catalog` and `catalogs` in package.json, in its `workspaces` object or at the top level.
 *   When the `workspaces` object has either, the top level is not read at all.
 *
 * npm has no catalogs.
 */
export const CATALOG_PREFIX = 'catalog:';

const PNPM_WORKSPACE = 'pnpm-workspace.yaml';
const YARNRC = '.yarnrc.yml';
const PACKAGE_JSON = 'package.json';

/** The range a catalog gives a package, or undefined when it has none to give. */
export type CatalogLookup = (pkg: string, catalog: string) => string | undefined;

/** One catalog: the range of each package. */
type Entries = ReadonlyMap<string, string>;

/** The entries of each catalog, by the name after `catalog:`, which is empty for the default. */
type Catalogs = (catalog: string) => Entries | undefined;

/** A part of the file that is not what it should be counts as missing. */
const lenient = <T>(schema: z.ZodType<T>) => schema.optional().catch(undefined);

const recordSchema = z.record(z.string(), z.unknown());

/** Values that are not text are no range: they are left out. */
const toEntries = (record: z.infer<typeof recordSchema>): Entries =>
  new Map(
    Object.entries(record).flatMap(([pkg, range]) =>
      typeof range === 'string' ? [[pkg, range] as const] : [],
    ),
  );

const entriesSchema = recordSchema.transform(toEntries);

const holderSchema = z.object({
  /** `entries` is pnpm's newer form, with settings beside it; `all` is the older, flat one. */
  catalog: lenient(
    recordSchema.transform((record) => ({
      all: toEntries(record),
      entries: entriesSchema.safeParse(record['entries']).data,
    })),
  ),
  catalogs: lenient(
    z
      .record(z.string(), lenient(entriesSchema))
      .transform((named) => new Map(Object.entries(named))),
  ),
});

type Holder = z.infer<typeof holderSchema>;

const definesCatalogs = (holder: Holder): boolean =>
  holder.catalog !== undefined || holder.catalogs !== undefined;

/** pnpm and Bun: `catalog:` and `catalog:default` are both the default catalog. */
const pnpmStyle =
  ({ catalog, catalogs }: Holder, withEntries: boolean): Catalogs =>
  (name) =>
    name === '' || name === 'default'
      ? ((withEntries ? catalog?.entries : undefined) ?? catalog?.all ?? catalogs?.get('default'))
      : catalogs?.get(name);

const yarnStyle =
  ({ catalog, catalogs }: Holder): Catalogs =>
  (name) =>
    name === '' ? catalog?.all : catalogs?.get(name);

/** The text, parsed as YAML or JSON, checked against the schema; undefined when it does not fit. */
const parseText = <T>(text: string, format: 'json' | 'yaml', schema: z.ZodType<T>) => {
  try {
    // Failsafe keeps every YAML value as written: 1.10 stays 1.10, not the number 1.1.
    const parsed: unknown =
      format === 'yaml' ? parse(text, { schema: 'failsafe' }) : JSON.parse(text);
    return schema.safeParse(parsed).data;
  } catch {
    return undefined;
  }
};

const packageJsonSchema = holderSchema.extend({ workspaces: lenient(holderSchema) });

/** A file's catalogs, or null when it defines none. */
const readCatalogs = (file: string, text: string): Catalogs | null => {
  if (file === PACKAGE_JSON) {
    const json = parseText(text, 'json', packageJsonSchema);
    if (json === undefined) {
      return null;
    }
    const { workspaces } = json;
    const holder = workspaces !== undefined && definesCatalogs(workspaces) ? workspaces : json;
    return definesCatalogs(holder) ? pnpmStyle(holder, false) : null;
  }
  const yaml = parseText(text, 'yaml', holderSchema);
  if (yaml === undefined || !definesCatalogs(yaml)) {
    return null;
  }
  return file === PNPM_WORKSPACE ? pnpmStyle(yaml, true) : yarnStyle(yaml);
};

/** The folder a path is in, with its slash: empty for the root. */
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);

/** The folders a package.json may take catalogs from, nearest first. */
export const ancestorFolders = (path: string): Array<string> => {
  let folder = folderOf(path);
  const folders = [folder];
  while (folder !== '') {
    folder = folderOf(folder.slice(0, -1));
    folders.push(folder);
  }
  return folders;
};

/** The files that may hold catalogs, besides package.json, which is read anyway. */
export const CATALOG_FILES = [PNPM_WORKSPACE, YARNRC] as const;

/** In one folder, which file decides when there are several. */
const SOURCES = [PNPM_WORKSPACE, YARNRC, PACKAGE_JSON] as const;

/**
 * Finds a package.json's catalogs: those of the nearest folder up from it with a file that defines
 * any. A catalog or entry missing there gives undefined; it is not looked for further up.
 */
export const createCatalogFinder = (
  texts: ReadonlyMap<string, string>,
): ((packagePath: string) => CatalogLookup) => {
  const parsed = new Map<string, Catalogs | null>();
  const catalogsIn = (folder: string): Catalogs | null => {
    for (const file of SOURCES) {
      const path = folder + file;
      if (!parsed.has(path)) {
        const text = texts.get(path);
        parsed.set(path, text === undefined ? null : readCatalogs(file, text));
      }
      const found = parsed.get(path) ?? null;
      if (found !== null) {
        return found;
      }
    }
    return null;
  };

  return (packagePath) => {
    let catalogs: Catalogs | null = null;
    for (const folder of ancestorFolders(packagePath)) {
      catalogs = catalogsIn(folder);
      if (catalogs !== null) {
        break;
      }
    }
    return (pkg, catalog) => {
      const range = catalogs?.(catalog)?.get(pkg);
      // An entry that points at another catalog is an error in every package manager.
      return range === undefined || range === '' || range.startsWith(CATALOG_PREFIX)
        ? undefined
        : range;
    };
  };
};
