#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { HELP, parseCommand } from './args.ts';
import type { Command } from './args.ts';
import { loadConfig } from './definitions.ts';
import type { Config } from './definitions.ts';
import { UserError } from './errors.ts';
import {
  describeAge,
  describeGaps,
  describeOrgs,
  formatProblems,
  formatUsages,
  printable,
  printableJson,
} from './format.ts';
import { readIndex, writeIndex } from './index-file.ts';
import type { Index } from './index-file.ts';
import { findUsages, limitToOrgs, resolveOrgs } from './query.ts';

const print = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

const note = (text: string): void => {
  process.stderr.write(`${text}\n`);
};

const showProgress = (message: string): void => {
  if (process.stderr.isTTY) {
    process.stderr.write(`\r\u001B[2K${message}`);
  }
};

const runSync = async (
  config: Config,
  { force, full }: { force: boolean; full: boolean },
): Promise<Index> => {
  // Loaded only here, so a question answered from the index does not pay for it.
  const [{ createGitHub, findToken }, { sync }] = await Promise.all([
    import('./github.ts'),
    import('./sync.ts'),
  ]);
  const started = performance.now();
  try {
    const { index, stats } = await sync({
      ...config,
      force,
      full,
      github: createGitHub(await findToken()),
      now: new Date(),
      onProgress: showProgress,
      previous: await readIndex(),
    });
    await writeIndex(index);
    showProgress('');
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    note(
      `Synced in ${seconds} s: read ${stats.read} of ${stats.total} repositories${stats.removed > 0 ? `, removed ${stats.removed}` : ''}.`,
    );
    return index;
  } catch (error) {
    showProgress('');
    throw error;
  }
};

const requireIndex = async (): Promise<Index> => {
  const index = await readIndex();
  if (index === null) {
    throw new UserError('there is no index yet: run "usedby sync" first');
  }
  return index;
};

const run = async (command: Command): Promise<number> => {
  switch (command.kind) {
    case 'help':
      print(HELP);
      return 0;
    case 'version': {
      const manifest = await readFile(new URL('../package.json', import.meta.url), 'utf8');
      print(z.object({ version: z.string() }).parse(JSON.parse(manifest)).version);
      return 0;
    }
    case 'sync': {
      const index = await runSync(await loadConfig(), command);
      describeGaps(index).forEach(note);
      return 0;
    }
    case 'problems':
      print(formatProblems(await requireIndex()));
      return 0;
    case 'find': {
      const { json, project, refresh } = command;
      const config = await loadConfig();
      const all = refresh
        ? await runSync(config, { force: false, full: false })
        : await requireIndex();
      const orgs = resolveOrgs(all, command.orgs);
      const index = limitToOrgs(all, orgs);
      const usages = findUsages(index, project, new Set(config.definitions.keys()));
      if (json) {
        print(
          printableJson({
            complete: describeGaps(index).length === 0,
            hiddenOrgs: index.hiddenOrgs ?? [],
            login: index.login,
            partial: index.repos.flatMap(({ name, warnings }) =>
              warnings.length > 0 ? [{ name, warnings }] : [],
            ),
            project,
            syncedAt: index.syncedAt,
            unread: index.unread,
            usages,
          }),
        );
      } else {
        print(
          usages.length === 0
            ? `No repository${describeOrgs(orgs)} uses ${printable(project)}.`
            : formatUsages(project, orgs, usages),
        );
        note(['', describeAge(index, orgs, new Date()), ...describeGaps(index)].join('\n'));
      }
      return usages.length === 0 ? 1 : 0;
    }
  }
};

try {
  process.exitCode = await run(parseCommand(process.argv.slice(2)));
} catch (error) {
  const text =
    error instanceof UserError
      ? `usedby: ${error.message}`
      : `usedby: unexpected error. Please report it: https://github.com/marckraw/usedby/issues\n${error instanceof Error ? error.stack : String(error)}`;
  // Requests still waiting their turn would keep the command running, for minutes at worst.
  process.stderr.write(`${text.split('\n').map(printable).join('\n')}\n`, () => process.exit(2));
}
