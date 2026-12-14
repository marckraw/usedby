import { parseArgs } from 'node:util';
import { messageOf, UserError } from './errors.ts';

export type Command =
  | { kind: 'find'; json: boolean; orgs: Array<string>; project: string; refresh: boolean }
  | { kind: 'help' }
  | { kind: 'problems' }
  | { kind: 'sync'; force: boolean; full: boolean }
  | { kind: 'version' };

export const HELP = `usedby: which of your GitHub repositories use a project, and at which version

Usage:
  usedby sync              Read the repositories you can reach into a local index
  usedby <project>         Show who uses a project, from the index
  usedby problems          Show the repositories that could not be read in full

A project is an npm package (react, @types/node) or a defined project (chaperone).
Use npm:<name> for an npm package that shares its name with a defined project or a command.

Options:
  --org <name>             Only repositories of this organization or account; repeat for more.
                           @me is your own account
  --refresh                Sync first, then answer
  --json                   Print JSON
  --full                   With sync: read every repository again, not only the changed ones
  --force                  With sync: go on when it leaves little of GitHub's hourly limit
  -h, --help               Show this help
  -v, --version            Show the version

Exit codes:
  0  done, or the project is used
  1  no repository uses the project
  2  usedby could not answer`;

const fail = (message: string): never => {
  throw new UserError(`${message}\nRun "usedby --help" for usage.`);
};

export const parseCommand = (args: Array<string>): Command => {
  const { positionals, values } = (() => {
    try {
      return parseArgs({
        allowPositionals: true,
        args,
        options: {
          force: { default: false, type: 'boolean' },
          full: { default: false, type: 'boolean' },
          help: { default: false, short: 'h', type: 'boolean' },
          json: { default: false, type: 'boolean' },
          org: { default: [], multiple: true, type: 'string' },
          refresh: { default: false, type: 'boolean' },
          version: { default: false, short: 'v', type: 'boolean' },
        },
      });
    } catch (error) {
      return fail(messageOf(error));
    }
  })();

  if (values.version) {
    return { kind: 'version' };
  }
  const [project, ...extra] = positionals;
  if (values.help || project === undefined) {
    return { kind: 'help' };
  }
  if (extra.length > 0) {
    return fail(`expected one project, got ${positionals.length}`);
  }
  if (project === 'sync' || project === 'problems') {
    if (
      values.json ||
      values.refresh ||
      values.org.length > 0 ||
      ((values.full || values.force) && project === 'problems')
    ) {
      return fail(`"usedby ${project}" does not take that option`);
    }
    return project === 'sync'
      ? { force: values.force, full: values.full, kind: 'sync' }
      : { kind: 'problems' };
  }
  if (values.full || values.force) {
    return fail(`--${values.full ? 'full' : 'force'} belongs to "usedby sync"`);
  }
  return {
    json: values.json,
    kind: 'find',
    orgs: values.org,
    project,
    refresh: values.refresh,
  };
};
