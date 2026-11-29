---
trigger: glob
globs: "tests/**/*.js"
description: Rules for offline tests
---
- Tests load production code from `smartbase-quickfill.user.js` directly; do not copy logic into tests.
- Plain node, no test frameworks. Print one PASS/FAIL line per case and a final count.
- Use fake IDs only; mask all but the last 3 digits in output.
