# What makes usedby fast

Measured on 2026-12-14 on an Apple M3 Pro, with one account that reaches about 1,100 repositories.

## GitHub decides the speed

| Step                                                              | Time   |
| ----------------------------------------------------------------- | ------ |
| List repositories, REST, 12 pages in parallel                     | 1.9 s  |
| List repositories, GraphQL, name and push date only               | 12.7 s |
| List repositories, GraphQL, with each HEAD commit                 | 78 s   |
| Read one root file from every repository, GraphQL, 50 per request | 5.8 s  |
| Read every file tree, REST, paced at 14 requests a second         | 79 s   |

GitHub allows 900 REST points a minute, and most reads cost 1, so about 1,100 trees take over a minute in any language.
A GraphQL query for file trees three levels deep failed (502) for 9 of 10 batches.

Pushed in the last day: 59 repositories. Last 7 days: 140. Last 30 days: 243. A refresh only has to read those.

## Languages

The same scanner in each, against a local fake GitHub: 12 list pages, then 1,109 trees, 50 at a time. Plain HTTP, no TLS. Medians.

|               | Scan, 200 ms per call | Scan, no latency | Local index query |
| ------------- | --------------------- | ---------------- | ----------------- |
| Rust          | 4.88 s                | 0.05 s           | 6 ms              |
| Go            | 4.90 s                | 0.17 s           | 10 ms             |
| Bun, compiled | 4.91 s                | 0.20 s           | 20 ms             |
| Node 24       | 4.99 s                | 0.57 s           | 33 ms             |
| Python 3.10   | 4.95 s                | 0.74 s           | 23 ms             |

Binary size: Rust 1.7 MB, Go 6.4 MB, Bun 63 MB. Java was not measured.

The choice is TypeScript on Node: the scan takes as long in every language, and npm is the easiest way to install it.

## Design that follows

1. First sync: list repositories, read each file tree, keep the dependency files (about 4,300 here).
2. Refresh: list again, and read only the repositories pushed since.
3. Every question is answered from the local index, without GitHub.

## What a simpler design misses

- The REST list missed 15 repositories that GraphQL returned, all under other people's accounts. usedby reads both.
- A root-file check misses projects configured in a subfolder: 46 found, against 48 from full trees.
