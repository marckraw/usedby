---
'usedby': minor
---

A sync no longer uses up GitHub's hourly limit, which `gh` and your other tools share. When reading more than 50 repositories would leave less than a fifth of it, usedby stops before it reads them and says when to try again. `usedby sync --force` goes on anyway.
