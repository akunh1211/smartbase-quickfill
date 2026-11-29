---
trigger: glob
globs: "**/*.user.js"
description: Rules for editing the SmartBase userscript
---
- Match Hebrew text by containing text, not exact full-string equality; keep RTL strings as-is.
- Never assume one DOM shape: find the nearest clickable ancestor, avoid matching the wrong ticket card.
- Success toasts only after the page state confirms the change.
- Run `node --check smartbase-quickfill.user.js` and the tests in `tests/` after every edit.
- Do not edit derived copies; do not add dependencies.
