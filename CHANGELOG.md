# usedby

## 0.6.0

### Minor Changes

- 2e2ba22: A sync no longer uses up GitHub's hourly limit, which `gh` and your other tools share. When reading more than 50 repositories would leave less than a fifth of it, usedby stops before it reads them and says when to try again. `usedby sync --force` goes on anyway.
- 2e2ba22: Leave organizations you do not need out of the index: add `"ignoreOrgs": ["acme"]` to `~/.config/usedby/config.json`.

## 0.5.0

### Minor Changes

- f971158: A dependency kept in a catalog shows its range, not `catalog:`. usedby reads the catalogs of pnpm (`pnpm-workspace.yaml`), Yarn 4.10 and later (`.yarnrc.yml`) and Bun (`package.json`), default and named. An alias such as `"ui": "npm:@acme/ui@^4.2.0"` counts as `@acme/ui` at `^4.2.0`. `workspace:`, `link:`, `file:`, `portal:`, git and URL ranges, and a catalog or entry that is missing, are shown as written, as before. The first sync after updating reads again the repositories whose index still has a `catalog:` or `npm:` range; the others are not read again.

## 0.4.0

### Minor Changes

- 0ffcecf: The built-in chaperone project also counts repositories that have the `chaperone-cli` npm package in a package.json, at that range. Where a repository has both, the package wins over an old `chaperoneVersion` pin. Your own definitions can do the same with the new `npm` field. The index you have stays valid: adding `npm` doesn't make the next sync read everything again.

## 0.3.0

### Minor Changes

- fec51b5: JSON answers say whether they are `complete`. They also list the repositories that could only be read in part (`partial`) and the account they are for (`login`).
- dd0dd16: usedby runs on Node 24.14 and later, not only on Node 26.

### Patch Changes

- 3f60c29: `GITHUB_API_URL` can no longer point usedby, and your token, at another server.
- 74e8f28: An unexpected error exits with 2. It was 1, which means that no repository uses the project.
- 0b81f8b: usedby installs the exact version of zod it was tested with.
- f0356af: A sync that fails ends right away. Before, it showed the error and then went on with the requests it had left, for minutes at worst.
- c547275: usedby asks the GitHub CLI for the token of github.com. Someone signed in to a company's own GitHub server only no longer has that server's token sent to github.com.
- c253a1d: usedby stops waiting for the GitHub CLI after 30 seconds and says what to do, instead of hanging.
- e1abcae: usedby now says when an organization is missing because your token is not authorized for its single sign-on, in answers, in `usedby problems` and in JSON (`hiddenOrgs`). Before, its repositories were left out without a word.
- 1868753: An absurdly long version or file path in someone's repository is cut short, so it can no longer flood the terminal.
- cc6bc04: One malformed dependency in a package.json no longer hides the others in it, and `usedby problems` names the file. Run `usedby sync --full` once to find what an earlier sync missed.
- 270b759: The cache folder is private to you, and a failed write no longer leaves a copy of the index behind.
- 45ab2ce: A repository whose dependency files add up to more than 20 MB can no longer use up the memory: the largest are left out, and `usedby problems` says so.
- af129d6: A relative `XDG_CACHE_HOME` or `XDG_CONFIG_HOME` is ignored, so the index cannot end up in the folder you happen to be in.
- 54f6f06: A repository with many copies of a defined project's file no longer stalls the sync: 1,000 of them took over a minute.
- 91936b1: A repository that took the name of a deleted or renamed one no longer shows the old one's dependencies.
- 0489122: Text from repositories can no longer carry line separators, direction switches or control characters into the terminal, in JSON and error messages too. JSON holds the same values as before.
- 457a5be: A `GH_TOKEN` with a line break or a space inside is refused with a clear message. Before, the error showed the token.
- f9bfeac: One file GitHub cannot give no longer stops the whole sync: its repository is named as unread and tried again next time. Errors from GitHub are shown as a message, not a stack trace.
- 4a0fb6f: A password or token inside a dependency's URL is replaced with `***`. An index made before keeps it until the repository changes: run `usedby sync --full` once to clear it.

## 0.2.0

### Minor Changes

- 6649ebc: Add `--org <name>` to see only the repositories of one organization or account. Repeat it for more, and use `@me` for your own account.

## 0.1.1

### Patch Changes

- af9a7cb: Releases are now published from GitHub, with npm provenance: npm shows which commit and build each version came from.
