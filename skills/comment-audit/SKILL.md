---
name: comment-audit
description: Check code comments against the repository's own rules, and decide which flagged comments to cut or keep.
metadata:
  agent-kit-scope: user
---

# Comment audit

`<skill>` is the folder this file is in. From the repository's root, check the comments on the staged lines:

```bash
node "<skill>/gate.mjs" --staged
```
