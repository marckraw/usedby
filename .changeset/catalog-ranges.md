---
'usedby': minor
---

A dependency kept in a catalog shows its range, not `catalog:`. usedby reads the catalogs of pnpm (`pnpm-workspace.yaml`), Yarn 4.10 and later (`.yarnrc.yml`) and Bun (`package.json`), default and named. An alias such as `"ui": "npm:@acme/ui@^4.2.0"` counts as `@acme/ui` at `^4.2.0`. `workspace:`, `link:`, `file:`, `portal:`, git and URL ranges, and a catalog or entry that is missing, are shown as written, as before. The first sync after updating reads again the repositories whose index still has a `catalog:` or `npm:` range; the others are not read again.
