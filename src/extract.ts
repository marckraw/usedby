import { z } from 'zod';
import { fallbackPaths, markerPaths, npmPaths } from './definitions.ts';
import type { Definition, Definitions } from './definitions.ts';
import type { NpmManifest, ProjectUse } from './index-file.ts';

/** Where a package.json names packages. One named twice keeps the range of the last: the one that installs it. */
const NPM_FIELDS = [
  'peerDependencies',
  'optionalDependencies',
  'devDependencies',
  'dependencies',
] as const;

const objectSchema = z.record(z.string(), z.unknown());

const parseJson = <T>(text: string, schema: z.ZodType<T>): T | null => {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
};

/** npm's own limit for a package name. */
const LONGEST_NAME = 214;
/** Longer than any real version or range. What a repository declares can be any text at all. */
const LONGEST_VERSION = 256;

/** A login in a URL, such as git+https://user:token@host. A bare git@ is no secret. */
const URL_LOGIN = /:\/\/(?!git@)[^/?#\s]+@/g;

/** The version as it is kept: without a login someone left in a URL, and not endless. */
const cleanVersion = (version: string): string => {
  const safe = version.replaceAll(URL_LOGIN, '://***@');
  return safe.length > LONGEST_VERSION ? `${safe.slice(0, LONGEST_VERSION)}…` : safe;
};

interface NpmRanges {
  /** Some of it is not a package with a version, and was left out. */
  malformed: boolean;
  ranges: Record<string, string>;
}

/** Every package a package.json names, with its range. A malformed one does not hide the others. */
export const readNpmRanges = (text: string): NpmRanges | null => {
  const json = parseJson(text, objectSchema);
  if (json === null) {
    return null;
  }
  const ranges = new Map<string, string>();
  let malformed = false;
  for (const field of NPM_FIELDS) {
    const named = objectSchema.safeParse(json[field] ?? {});
    malformed ||= !named.success;
    for (const [name, range] of Object.entries(named.data ?? {})) {
      if (typeof range !== 'string' || name.length > LONGEST_NAME) {
        malformed = true;
      } else {
        ranges.set(name, cleanVersion(range));
      }
    }
  }
  return { malformed, ranges: Object.fromEntries(ranges) };
};

/** The paths whose text {@link extract} needs, given every path in the repository. */
export const wantedPaths = (
  definitions: Definitions,
  paths: ReadonlyArray<string>,
): Set<string> => {
  const wanted = new Set(npmPaths(paths));
  for (const definition of definitions.values()) {
    const markers = markerPaths(definition, paths);
    if (markers.length === 0) {
      continue;
    }
    for (const path of [
      ...markers,
      ...definition.fallbacks.flatMap(({ files }) => fallbackPaths(files, paths)),
    ]) {
      wanted.add(path);
    }
  }
  return wanted;
};

type Declared = Pick<ProjectUse, 'from' | 'version'>;

const NOT_DECLARED: Declared = { from: null, version: null };

/**
 * Finds the version the fallbacks give a marker: the first one, where the marker itself is read
 * before other files. Each file is searched once, however many markers there are.
 */
const createFinder = (
  { fallbacks }: Definition,
  paths: ReadonlyArray<string>,
  texts: ReadonlyMap<string, string>,
): ((marker: string) => Declared) => {
  const found = fallbacks.map(({ files, pattern }) => {
    const search = new RegExp(pattern);
    return new Map(
      fallbackPaths(files, paths).flatMap((from) => {
        const version = search.exec(texts.get(from) ?? '')?.[1];
        return version === undefined ? [] : [[from, { from, version: cleanVersion(version) }]];
      }),
    );
  });
  const firsts = found.map((byPath) => byPath.values().next().value);
  return (marker) => {
    for (const [index, byPath] of found.entries()) {
      const declared = byPath.get(marker) ?? firsts[index];
      if (declared !== undefined) {
        return declared;
      }
    }
    return NOT_DECLARED;
  };
};

export interface Extracted {
  npm: Array<NpmManifest>;
  uses: Array<ProjectUse>;
  /** Files that should name dependencies but could not be parsed. */
  invalid: Array<string>;
  /** Files with a dependency that is not a package with a version. The others in it are in `npm`. */
  malformed: Array<string>;
}

/** What a repository uses. `texts` holds the content of every path in {@link wantedPaths}. */
export const extract = (
  definitions: Definitions,
  paths: ReadonlyArray<string>,
  texts: ReadonlyMap<string, string>,
): Extracted => {
  const npm: Array<NpmManifest> = [];
  const uses: Array<ProjectUse> = [];
  const invalid: Array<string> = [];
  const malformed: Array<string> = [];

  for (const path of npmPaths(paths)) {
    const read = readNpmRanges(texts.get(path) ?? '');
    if (read === null) {
      invalid.push(path);
      continue;
    }
    if (read.malformed) {
      malformed.push(path);
    }
    if (Object.keys(read.ranges).length > 0) {
      npm.push({ path, ranges: read.ranges });
    }
  }

  for (const [project, definition] of definitions) {
    const markers = markerPaths(definition, paths);
    if (markers.length === 0) {
      continue;
    }

    const findDeclared = createFinder(definition, paths, texts);
    for (const path of markers) {
      const field =
        definition.versionField === undefined
          ? undefined
          : parseJson(texts.get(path) ?? '', objectSchema)?.[definition.versionField];
      uses.push(
        typeof field === 'string'
          ? { from: path, path, project, version: cleanVersion(field) }
          : { ...findDeclared(path), path, project },
      );
    }
  }

  return { invalid, malformed, npm, uses };
};
