# usedby

Find every GitHub repository you can reach that uses a project, and which version it uses.

```console
$ usedby chaperone
chaperone is used by 3 repositories.

REPOSITORY   VERSION       SEEN IN                   LAST PUSH
ada/engine   0.12.0        .chaperone.json           2026-12-08
ada/notes    0.7.1         .github/workflows/ci.yml  2026-09-22
ada/poems    not declared  .chaperone.json           2026-03-10

Versions: 0.12.0 (1), 0.7.1 (1), not declared (1)
```

It covers your own repositories, your organizations' and the ones you collaborate on, private ones included. It only reads: nothing on GitHub changes.

## Use

You need Node 24.14 or later, and to be signed in with the [GitHub CLI](https://cli.github.com) (`gh auth login`) or have a token in `GH_TOKEN`.

```sh
usedby sync              # Read your repositories into a local index
usedby react             # Who uses an npm package
usedby chaperone         # Who uses a defined project
usedby zod --org acme    # Only in one organization or account; repeat --org for more
usedby zod --org @me     # Only in your own account
usedby zod --refresh     # Sync first, then answer
usedby zod --json        # For scripts
usedby problems          # What could not be read in full
```

The first sync reads every repository. With about 1,100 of them it takes a minute and a half, and with 2,500 close to four minutes, much of it waiting for GitHub's rate limit. After that, `usedby sync` reads only the repositories pushed to since and the ones you could not reach before. Questions are answered from the index without GitHub.

### GitHub's hourly limit

Reading a repository takes one request, and GitHub allows an account 5,000 an hour. Everything that uses your account shares them: `gh`, your editor, scripts and agents. So a sync of more than 50 repositories stops before it starts reading when it would leave less than a fifth of the limit, and says when to try again. `usedby sync --force` goes on anyway, as long as there are enough requests left.

`usedby sync --full` reads every repository again. You rarely need it: the release notes say when.

Exit codes: `0` the project is used, `1` no repository uses it, `2` usedby could not answer.

A script should also look at `complete` in the JSON. It is `false` when something is missing: `hiddenOrgs`, `unread` and `partial` say what. `syncedAt` says how old the answer is.

## Projects that are not npm packages

For an npm package, usedby reads every `package.json`. Any other project needs a definition: the file that shows a repository uses it, and where the version is. [Chaperone](https://github.com/marckraw/chaperone-cli) is built in. Add your own in `~/.config/usedby/config.json`:

```json
{
  "projects": {
    "terraform": {
      "file": ".terraform-version",
      "fallbacks": [{ "files": "**/.terraform-version", "pattern": "(\\d+\\.\\d+\\.\\d+)" }]
    }
  }
}
```

| Field           | Meaning                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `file`          | A repository uses the project when it has a file with this name, in any folder.                   |
| `versionField`  | The top-level field of that file that holds the version, when the file is JSON.                   |
| `fallbacks`     | Where else to look, in order: `files` is a glob, and the first group of `pattern` is the version. |
| `ignoreFolders` | Folder names whose copies of the file do not count, such as `fixtures`.                           |

Changing a definition makes the next sync read every repository again. A definition wins over an npm package with the same name: ask for the package with `npm:<name>`.

## Leaving organizations out

Name the organizations and accounts you do not need in `~/.config/usedby/config.json`, next to `projects`, and the next sync leaves their repositories out of the index:

```json
{ "ignoreOrgs": ["acme"] }
```

Answers do not mention them. Take a name off the list and the next sync reads its repositories again.

## Limits

- It reads default branches only.
- It shows the version a repository declares (for npm, the range in `package.json`), not the one a machine has installed.
- A new fork in someone else's account is found by `usedby sync --full`, not by a normal sync.
- The index holds the names of your private repositories. It stays on your machine, in `~/.cache/usedby/index.json`, readable only by you.

## Development

```sh
npm install
npm run check    # Types, lint, format and tests
npm run dev -- zod
```

Linting uses [Cloudflare's Oxlint config](https://github.com/cloudflare/oxlint-config). [docs/speed-analysis.md](docs/speed-analysis.md) has the measurements behind the design.

### Releases

1. A change to the package comes with a changeset: run `npx changeset`, pick patch, minor or major, and describe the change for the people who use it. `npx changeset --empty` is for a change that needs no release.
2. Merged changesets gather in a "Version Packages" pull request.
3. Merging that pull request publishes to npm and creates the GitHub release.

## License

MIT
