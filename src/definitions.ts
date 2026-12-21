import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import { z } from 'zod';
import { messageOf, UserError } from './errors.ts';
import { xdgFolder } from './xdg.ts';

const patternSchema = z.string().refine((value) => {
  try {
    return new RegExp(value).source.length > 0;
  } catch {
    return false;
  }
}, 'must be a regular expression');

const definitionSchema = z.strictObject({
  /** A repository uses the project when it has a file with this name, in any folder. */
  file: z.string().min(1),
  /** The top-level field of that file (JSON) that holds the version. */
  versionField: z.string().min(1).optional(),
  /** Where else a version can be declared, tried in order when the field gives none. */
  fallbacks: z
    .array(z.strictObject({ files: z.string().min(1), pattern: patternSchema }))
    .default([]),
  /** Folder names whose copies of the file do not count, such as test fixtures. */
  ignoreFolders: z.array(z.string()).default([]),
  /**
   * The project's npm package. A repository where a package.json outside `ignoreFolders` names it
   * uses the project at that range, and the definition's other places are not read for that
   * repository at all.
   */
  npm: z.string().min(1).optional(),
});

const configSchema = z.strictObject({
  /** Organizations and accounts whose repositories are not read. */
  ignoreOrgs: z.array(z.string().min(1)).default([]),
  projects: z.record(z.string(), definitionSchema).default({}),
});

export type Definition = z.infer<typeof definitionSchema>;

export type Definitions = ReadonlyMap<string, Definition>;

export interface Config {
  definitions: Definitions;
  ignoreOrgs: ReadonlyArray<string>;
}

/** Projects found by more than a package.json: Chaperone was only a binary before 0.13. */
const BUILT_IN: Readonly<Record<'chaperone', Definition>> = {
  chaperone: {
    file: '.chaperone.json',
    versionField: 'chaperoneVersion',
    fallbacks: [
      {
        files: '.github/workflows/*.{yml,yaml}',
        pattern: String.raw`(?:CHAPERONE_VERSION\s*[:=]\s*["']?|chaperone-cli/releases/download/)v?(\d+\.\d+\.\d+[\w.-]*)`,
      },
      {
        files: '{scripts,tools}/**/chaperone*.{js,mjs,ts,sh}',
        pattern: String.raw`\bVERSION\s*=\s*["']v?(\d+\.\d+\.\d+[\w.-]*)["']`,
      },
    ],
    ignoreFolders: ['canaries', 'fixtures', '__fixtures__'],
    npm: 'chaperone-cli',
  },
};

export const configPath = (): string =>
  join(
    xdgFolder(process.env['XDG_CONFIG_HOME'], join(homedir(), '.config')),
    'usedby',
    'config.json',
  );

/** The user's configuration, with the built-in definitions; the user's win. */
export const parseConfig = (text: string | null, source: string): Config => {
  if (text === null) {
    return { definitions: new Map(Object.entries(BUILT_IN)), ignoreOrgs: [] };
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new UserError(`${source} is not valid JSON: ${messageOf(error)}`);
  }

  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    throw new UserError(`${source} is not valid:\n${z.prettifyError(parsed.error)}`);
  }
  const { ignoreOrgs, projects } = parsed.data;
  return {
    definitions: new Map([...Object.entries(BUILT_IN), ...Object.entries(projects)]),
    ignoreOrgs,
  };
};

export const parseDefinitions = (text: string | null, source: string): Definitions =>
  parseConfig(text, source).definitions;

export const loadConfig = async (path = configPath()): Promise<Config> => {
  let text: string | null = null;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new UserError(`cannot read ${path}: ${messageOf(error)}`);
    }
  }
  return parseConfig(text, path);
};

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Whether a folder on the path has one of these names. */
export const isBelow = (path: string, folders: ReadonlyArray<string>): boolean =>
  path
    .split('/')
    .slice(0, -1)
    .some((folder) => folders.includes(folder));

/** The files that mark a repository as using the project. */
export const markerPaths = (definition: Definition, paths: ReadonlyArray<string>): Array<string> =>
  paths.filter(
    (path) =>
      baseName(path) === definition.file &&
      !isBelow(path, ['node_modules', ...definition.ignoreFolders]),
  );

/** The files a fallback reads, in path order. */
export const fallbackPaths = (files: string, paths: ReadonlyArray<string>): Array<string> =>
  paths.filter((path) => matchesGlob(path, files));

/** The package.json files of the repository itself. */
export const npmPaths = (paths: ReadonlyArray<string>): Array<string> =>
  paths.filter((path) => baseName(path) === 'package.json' && !isBelow(path, ['node_modules']));
