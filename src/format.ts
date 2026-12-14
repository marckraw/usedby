import type { Index } from './index-file.ts';
import { explainHidden } from './query.ts';
import type { Usage } from './query.ts';

const UNDECLARED = 'not declared';

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** Names, paths and versions come from other people's repositories: keep them from steering the terminal. */
export const printable = (text: string): string => text.replaceAll(/[\p{C}\p{Zl}\p{Zp}]/gu, '?');

/** JSON that is also safe to look at in a terminal: the same value to any parser. */
export const printableJson = (value: object): string =>
  JSON.stringify(value, null, 2).replaceAll(/[\u007F-\u009F\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character
      .split('')
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
      .join(''),
  );

export const formatAge = (since: Date, now: Date): string => {
  const minutes = Math.floor((now.getTime() - since.getTime()) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${plural(minutes, 'minute')} ago`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 48
    ? `${plural(hours, 'hour')} ago`
    : `${plural(Math.floor(hours / 24), 'day')} ago`;
};

/** " in a, b", or nothing without a filter. */
export const describeOrgs = (orgs: ReadonlyArray<string>): string =>
  orgs.length === 0 ? '' : ` in ${orgs.map(printable).join(', ')}`;

const WIDEST_CELL = 120;

const formatTable = (table: ReadonlyArray<ReadonlyArray<string>>): string => {
  const rows = table.map((row) =>
    row.map((cell) => (cell.length > WIDEST_CELL ? `${cell.slice(0, WIDEST_CELL - 1)}…` : cell)),
  );
  const widths = (rows[0] ?? []).map((_, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  return rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
};

/** One row per repository and version, with the places that declare it. */
const toRows = (usages: ReadonlyArray<Usage>): Array<Array<string>> => {
  const groups = Map.groupBy(usages, ({ repo, version }) => JSON.stringify([repo, version]));
  return [...groups.values()].flatMap((group) => {
    const [usage] = group;
    if (usage === undefined) {
      return [];
    }
    const more = group.length > 1 ? ` (+${group.length - 1} more)` : '';
    const notes = [usage.archived ? 'archived' : '', usage.fork ? 'fork' : ''].filter(Boolean);
    return [
      [
        usage.repo,
        usage.version ?? UNDECLARED,
        `${usage.from ?? usage.path}${more}`,
        usage.pushedAt?.slice(0, 10) ?? 'never',
        notes.join(', '),
      ].map(printable),
    ];
  });
};

/** How current the answer is, and how many repositories it covers. */
export const describeAge = (index: Index, orgs: ReadonlyArray<string>, now: Date): string =>
  `Synced ${formatAge(new Date(index.syncedAt), now)}: ${plural(index.repos.length, 'repository', 'repositories')} ${printable(index.login)} can reach${describeOrgs(orgs)}.`;

/** What is missing from the answer, one line for each kind of gap. */
export const describeGaps = (index: Index): Array<string> => {
  const lines: Array<string> = [];
  const hidden = index.hiddenOrgs ?? [];
  if (hidden.length > 0) {
    lines.push(`Missing from this answer: ${printable(explainHidden(hidden))}`);
  }
  if (index.unread.length > 0) {
    lines.push(
      `${plural(index.unread.length, 'repository', 'repositories')} could not be read, so this may be out of date for: ${index.unread.map(({ name }) => printable(name)).join(', ')}`,
    );
  }
  const partial = index.repos.filter(({ warnings }) => warnings.length > 0).length;
  if (partial > 0) {
    lines.push(
      `${plural(partial, 'repository', 'repositories')} could only be read in part: "usedby problems" lists them.`,
    );
  }
  return lines;
};

export const formatUsages = (
  project: string,
  orgs: ReadonlyArray<string>,
  usages: ReadonlyArray<Usage>,
): string => {
  const repos = new Set(usages.map(({ repo }) => repo)).size;
  const rows = toRows(usages);
  const versions = Map.groupBy(rows, ([, version]) =>
    (version ?? UNDECLARED).slice(0, WIDEST_CELL),
  );
  return [
    `${printable(project)} is used by ${plural(repos, 'repository', 'repositories')}${describeOrgs(orgs)}.`,
    '',
    formatTable([['REPOSITORY', 'VERSION', 'SEEN IN', 'LAST PUSH', ''], ...rows]),
    '',
    `Versions: ${[...versions].map(([version, { length }]) => `${version} (${length})`).join(', ')}`,
  ].join('\n');
};

export const formatProblems = (index: Index): string => {
  const problems = [
    ...(index.hiddenOrgs ?? []).map((org) => [org, explainHidden([org])]),
    ...index.unread.map(({ name, reason }) => [name, `could not be read: ${reason}`]),
    ...index.repos.flatMap(({ name, warnings }) => warnings.map((warning) => [name, warning])),
  ];
  return problems.length === 0
    ? 'Every repository was read in full.'
    : formatTable(problems.map((row) => row.map(printable)));
};
