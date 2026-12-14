import { z } from 'zod';
import { fallbackPaths, markerPaths, npmPaths } from './definitions.ts';
import type { Definition, Definitions } from './definitions.ts';
import type { NpmManifest, ProjectUse } from './index-file.ts';

const rangesSchema = z.record(z.string(), z.string()).optional().catch(undefined);

const packageSchema = z.object({
  dependencies: rangesSchema,
  devDependencies: rangesSchema,
  optionalDependencies: rangesSchema,
  peerDependencies: rangesSchema,
});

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

/** Every package a package.json names, with its range. A package named twice keeps the range that installs it. */
export const readNpmRanges = (text: string): Record<string, string> | null => {
  const json = parseJson(text, packageSchema);
  return json === null
    ? null
    : Object.fromEntries(
        Object.entries({
          ...json.peerDependencies,
          ...json.optionalDependencies,
          ...json.devDependencies,
          ...json.dependencies,
        }).flatMap(([name, range]) =>
          name.length > LONGEST_NAME ? [] : [[name, cleanVersion(range)]],
        ),
      );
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

  for (const path of npmPaths(paths)) {
    const ranges = readNpmRanges(texts.get(path) ?? '');
    if (ranges === null) {
      invalid.push(path);
    } else if (Object.keys(ranges).length > 0) {
      npm.push({ path, ranges });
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

  return { invalid, npm, uses };
};
