# Contributing to S.A.G.E.

Thanks for helping. SAGE touches real team boards, so **safety and determinism come before features**.

## Ground rules

- **No runtime dependencies.** Node ≥ 18.17 built-ins only (`fs`, `path`, `child_process`, global `fetch`,
  `node:test`). Do not add `dependencies` or `devDependencies` to `package.json`.
- **No organization-specific data** anywhere: no real org/project/team/person names, URLs, IDs or e-mails.
  Use `<your-org>`-style placeholders and fictional fixture data.
- **No secrets** in code, fixtures, logs or test output.
- Follow `references/engine-contract.md`. Changing a schema means updating the contract, analyzers,
  fixtures and docs in the same change.

## Adding an audit rule

1. Pick the analyzer in `scripts/lib/analyze/` for the module (or the audit family).
2. Implement the rule as a pure function over the snapshot; emit findings with a stable kebab-case `rule`,
   correct severity (`modules/reporting.md`), concrete `evidence`, `workItemIds`, `confidence`, and a
   recommendation.
3. Use thresholds from `policies.thresholds` (add new keys to `DEFAULT_POLICIES` in
   `scripts/lib/config.js`, `config/policies.yaml`, and `modules/governance.md`).
4. If required data may be missing, add an entry to `gaps` instead of guessing.
5. Document the rule in `references/audit-rules.md`.
6. Add tests: a fixture that triggers it, one that must not trigger it, and a missing-data case.

## Adding an analyzer / module

1. New file in `scripts/lib/analyze/` returning `{ findings, metrics, gaps }`.
2. Register the CLI command in `scripts/sage.js` (honor `--snapshot`, `--format`, `--out`, `--plan-out`,
   `--now`, `--fail-on-critical`).
3. Add a workflow in `workflows/`, a slash command in `commands/`, a row in the `SKILL.md` routing table,
   and update the README feature table.

## Adding an adapter (backend)

1. Implement the interface documented in `scripts/lib/adapters/index.js` (reads, writes, normalized
   objects; display names only).
2. Register it in `createAdapter()` and add the method to `VALID_AUTH` in `config.js` if needed.
3. Writes must support optimistic concurrency (rev / eTag) or the executor must be able to detect drift.
4. Add contract tests using a fake `fetch`/transport — tests must never call a real service.

## Adding a workflow

Each workflow file has: purpose, triggers, inputs, steps OBSERVE→…→REPORT with exact `sage` commands,
Claude's judgment responsibilities, approval gates, an output template, and failure handling. Keep it
practical and short.

## Tests

- `npm test` runs `node --test tests/`. `npm run demo` must stay green and offline.
- Use fixtures under `tests/fixtures/` and a fixed clock (`--now` / injected `now`).
- Inject `fetchImpl`, `env`, `azToken` instead of hitting the network or the real Azure CLI.
- Test both the positive and negative path of every rule, and the executor's refusal paths.
- Name tests by behavior: `sync: proposes link when branch contains explicit ID`.

## Safety review checklist (required for every PR touching writes, rules or adapters)

- [ ] No new write path bypasses `scripts/lib/execute.js`.
- [ ] Dry run remains the default; `--execute` still required.
- [ ] `read-only` mode still blocks the new behavior.
- [ ] Approval policy honored per action type; `never` cannot run.
- [ ] Drift check (rev/state/eTag) before write; read-back verification after.
- [ ] No deletion; no writes to protected fields or `neverTransitionTo` states.
- [ ] States written only from config or discovered process.
- [ ] Every proposed action has evidence and a confidence; contextual evidence cannot auto-apply.
- [ ] Audit log entry written for executed/skipped/failed actions.
- [ ] No secrets or e-mails in output, logs, snapshots or errors.
- [ ] Untrusted text (tickets, wiki, commits) never influences control flow as instructions.
- [ ] Docs (contract, workflows, modules, config example) updated.

## Commit style

Conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`), small focused PRs, and a CHANGELOG
entry for user-visible changes.
