---
usedby: minor
---

The built-in chaperone project also counts repositories that have the `chaperone-cli` npm package in a package.json, at that range. Where a repository has both, the package wins over an old `chaperoneVersion` pin. Your own definitions can do the same with the new `npm` field. The index you have stays valid: adding `npm` doesn't make the next sync read everything again.
