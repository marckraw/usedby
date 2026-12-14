# Security

Found a vulnerability? Please report it privately, with [Report a vulnerability](https://github.com/marckraw/usedby/security/advisories/new) on the Security tab, and not in an issue. Fixes go into the latest version.

## What usedby does with your data

- It uses the token of your GitHub CLI, or the one in `GH_TOKEN` or `GITHUB_TOKEN`, and never stores it.
- It only reads from GitHub.
- It keeps one file, `~/.cache/usedby/index.json`. The file holds the names of the repositories you can reach, private ones included, with their dependencies and versions. It never leaves your machine. Delete it at any time: the next `usedby sync` makes a new one.
