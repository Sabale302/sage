---
description: Check that SAGE works here — Node, git, the project config, the Azure DevOps sign-in and the connection — and say how to fix what is missing
argument-hint: (no arguments)
---

Use the **sage** skill (S.A.G.E. — Scrum Automation & Governance Engine). Resolve `<skill-dir>` (the
directory containing the sage `SKILL.md`). Below, `sage` means `node "<skill-dir>/scripts/sage.js"`.

User request / arguments: $ARGUMENTS

1. Run `sage doctor` in the current repository. It prints one `PASS`, `WARN` or `FAIL` line for each check.
2. Give the result in plain language: what works, and for each `WARN` or `FAIL` the one next step to fix it.
   For example: not signed in → run `az login` (or set `AZURE_DEVOPS_EXT_PAT`); no config → offer `sage init`
   and help fill in organization, project, team and repository (ask, never guess).
3. If everything passes, say so in one line and suggest `/sage start` or `/sage daily`.

Safety (always): doctor is read-only; change nothing from here; never print tokens or other secrets.
