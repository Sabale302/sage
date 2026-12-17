# Workflow: Backlog Capture (the board is the backlog)

**Purpose:** Keep one list of work: the Azure DevOps board. Capture new work as tickets, find a ticket that
already covers it, mark work done, drop it, or merge duplicates. One ticket for each piece of work, and
related tickets linked, so whoever picks one up sees the rest.

**Triggers:** `/sage backlog add|find|done|drop|merge …`, "add this to the backlog", "log this as a bug",
"is there a ticket for …", "drop #123, we do not need it", "merge #12 into #10", "move our backlog file to
the board".

`sage` below means `node "<skill-dir>/scripts/sage.js"`. Every write goes through a plan: preview first,
show the actions, then `--approve <ids> --execute` after the user says yes.

## Add (dedupe, then add or extend, then link)

1. **Find first.** Run `sage item find --text "<the statement, file paths, identifiers, error text>"`.
   The engine ranks open tickets by shared words only.
2. **Judge by meaning (Claude).** Open the top candidates (`az boards work-item show --id N` or the
   snapshot). Look for the same cause, the same code path, or the same outcome — not only the same words.
   - A ticket covers it → propose to extend it:
     `sage item add --extend N --title "<new detail in one line>" --description "<more>"`.
     This adds a dated comment. It does not create a ticket.
   - It overlaps partly → tell the user which ticket and why. Let the user choose: extend, or add and link.
   - Nothing covers it → go to step 3.
3. **Add.** Draft the title and description in plain words, from what the user said. Do not invent scope.
   If the work is not clear, ask. Then run:
   ```bash
   sage item add --tag <tag> --title "..." --description "what the work is and why" [--ac "what done looks like"] [--related 12,34] [--parent N] [--area "Project\Area"]
   ```
   When the type has a body template (`capture.bodyTemplates`), pass one `--section-<slug> "text"` per section
   (for example `--section-steps`), not headings in `--description`. The engine writes the headings, and with
   `field` (for example a Bug's Repro Steps) it writes the body there too. The preview warns about each section
   that was not given: ask the user for it, or leave it out. Do not invent the text.
   The type comes from `capture.typeByTag` (or `--wi-type`). The ticket goes to `capture.iterationPath`
   (default: the project root, so the backlog, not a sprint). The area is `--area`, else `capture.areaPath`,
   else the project's default area. The preview shows the draft (type, title, parent, iteration, area, tags,
   related links): read it out to the user before you approve. The engine stops when an open ticket has a
   very similar title; extend that ticket, or pass `--force` only after the user confirms it is new work.
   Every type in `workItems.requireParent` needs a `--parent` of a type in `workItems.hierarchy` (with
   `workItems.parentRule: refuse` the engine stops without one). Ask the user for the parent; never offer
   "no parent" for such a type. A new parent (for example a new Feature or Epic) needs its own draft and approval.
   A new parent of work that is already started starts in the started state
   (`workItems.transitions.workStarted`). Never leave a parent in a Proposed state while a child is in
   progress or done.
4. **Link.** Search again for tickets the new one touches: the same module or file, one that blocks or
   unblocks it, a follow-up of the same work. Put them in `--related` (on add or extend). Show the links in
   the plan.
5. **Approve and run.** Show the plan. After the user's OK, re-run the same command with
   `--approve A-001[,A-002…] --execute`.

Report in one line: "extended #N", or "added #N, related #A, #B", or "added #N, nothing related found".

## Done, drop, merge, parent

| Request | Command | What it does |
|---|---|---|
| The work is done | `sage item done --id N [--note "outcome"]` | Outcome comment, then the completion state (honours `workItems.transitions.qaSignOff`) |
| The work is not needed | `sage item drop --id N --reason "why"` | Reason comment, then the removed state |
| Two tickets are the same work | `sage item merge --keep N --ids A,B` | N gets one comment that copies the title and description of A and B, plus `related` links; A and B get "Merged into #N" and move to the removed state |
| The ticket sits under the wrong parent | `sage item parent --id N --parent M` | M becomes the parent of N; the old parent link goes in the same update. The type check of `workItems.hierarchy` applies (`workItems.parentRule: refuse` stops a wrong type) |
| An existing ticket needs its acceptance criteria (or another field) set | write a one-action `update_fields` plan, then `sage apply --plan <file>` (dry run), then `--approve A-001 --execute` | There is no `item` command to edit fields. Obey `quality.acceptanceCriteriaFormat`. After the run, read the ticket back and count the `<li>` items against the plan |

- A ticket that is already finished or removed is refused ("nothing to drop").
- Drop and merge are the only workflows that may move a ticket to the removed state. They use the plan
  modules `backlog-drop` and `backlog-merge`, which `protected.allowTransitionTo` allows. The move still
  needs approval of its action id. Show the reason or the merge text before you ask. `sage apply --plan`
  ignores these exceptions (anyone can edit a plan file), so run the `item` command itself.
- Before a merge, read both tickets and make sure that no detail of the folded ticket (repro steps, open
  questions) is lost. If the copied text is cut short, add the rest in an extra comment.

## Suggest on keywords (passive)

When the user is not running this workflow, watch for phrases that sound like backlog material:

- **feature / idea:** "we should", "it'd be nice if", "what if we", "someday", "eventually"
- **bug:** "this is broken", "there's a bug", "regression", "broken in prod"
- **tech-debt:** "this is hacky", "clean this up later", "todo", "fixme"
- **spike:** "half-formed thought", "just thinking out loud", "quick spike"
- **question:** "not sure how", "we haven't decided", "open question"

When one hits, suggest once, in one line: *"Sounds like a backlog item — want me to add it to the board?"*
Do not write anything without a yes. Do not repeat the suggestion in the same turn.

## Move a local backlog file to the board (one time)

For a team that kept its backlog in a markdown file (`localBacklog.path`):

1. Set `localBacklog.ticketTags` (the tags that identify an item's ticket; default `'{id}'`, e.g. `'{id}'`
   then `'bnk:{slug}'`), `localBacklog.migrateTags` (tags for new tickets) and `capture.typeByTag`. Keep the
   first ticket tag in `migrateTags` too, so a re-run finds the tickets that an earlier run created.
   A new ticket gets its title from the item's `- **title:** <text>` line (`localBacklog.titleLine`), else
   from the slug ("wmc-only-billing" → "Wmc only billing"). Before the run, add a plain-language title line
   to each item that gets a new ticket: a title that a PO, a tester and a developer all understand.
2. Preview: `sage local-backlog --migrate`. The report lists, for each item:
   - **already linked** (`- **ado:** #N` in the file): skipped, so re-runs are safe;
   - **link to an existing ticket**: the ticket that carries the tags (a Story with child Tasks that carry
     the same tag counts once: its root);
   - **ambiguous**: 2 or more tickets fit, or one ticket fits 2 items. Link these by hand, then re-run;
   - **blocked**: no type for the tag, or no state for the item's status;
   - **board changes**: tickets to create (with their final state) and state moves where the file is ahead
     of the board. A ticket ahead of the file is reported only; SAGE never moves a ticket back.
3. Review the plan with the user, item by item. Get approval for each action id.
4. Run: `sage local-backlog --migrate --approve <ids> --execute`. This creates the tickets, moves the
   states, and writes the `ado:` links for the created tickets into the file. Links to tickets found by tag
   need their own approval: add `links` (`--approve <ids>,links`) or use `--approve all`.
5. Re-run until nothing is left. `limits.maxCreatesPerRun` (default 5) caps each run; the next run
   continues. For example, 27 new tickets take 6 runs.

Dropped items: the move to the removed state is held unless a temporary policies file allows it for this
run only. SAGE loads one policies file, so make a full copy:

1. Copy `.sage/policies.yaml` to `.sage/policies.migrate.yaml`. If the repo has no `.sage/policies.yaml`,
   copy the skill's `config/policies.yaml`.
2. Add this under `protected:` in the copy (block style; the config reader does not read `{ a: b }`).
   The default map already allows `backlog-drop` and `backlog-merge`. This map replaces it, so keep
   those two and add `local-backlog-migrate`:
   ```yaml
     allowTransitionTo:
       backlog-drop:
         - Removed
       backlog-merge:
         - Removed
       local-backlog-migrate:
         - Removed
   ```
3. Copy `.sage/config.yaml` to `.sage/config.migrate.yaml` and set `policiesFile: policies.migrate.yaml` in it.
4. Run the migration with `--config .sage/config.migrate.yaml`.
5. Delete both copies after the migration.

After the migration, keep the backlog file as a read-only archive (each item points to its ticket) and use
this workflow for all new work.
