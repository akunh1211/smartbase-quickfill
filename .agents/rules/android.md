---
trigger: glob
globs: "android-app/**/*.java"
description: Rules for the Android wrapper and GPS service
---
- GPS provider only; filter accuracy over 20 m, stationary floor max(12 m, accuracy), stand-still guard, teleport guard. Do not subtract accuracy per segment.
- No network location provider, no extra permissions without owner approval.
- Java cannot be compiled offline here: keep changes small and mirror the logic in the userscript fallback.
- Never put keystore paths, passwords or tokens in source.
