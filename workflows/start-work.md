# Workflow: Start Work

**Purpose:** Get a developer from "what should I do?" to "branch ready, ticket updated" in one step. They
either pick a ticket already assigned to them, or describe new work and SAGE drafts a ticket for it. Then SAGE
assigns it to them, puts it in the current sprint, moves it to the process's "started" state, leaves a short
comment and creates a local git branch.

**Triggers:** "start working on 1234", "pick up a task", "what's on my plate?", "create a ticket and start",
"I'm going to fix the login bug", `/sage start`.

**Inputs:** config (org/project/team), the signed-in Azure DevOps user, the current sprint, and either a work
item ID or a plain description of the new work.

## Plain language (always)

Write every ticket title, description, acceptance criteria and comment in everyday language that someone
outside the team could follow. Short sentences. No jargon, internal code names or abbreviations unless the
team already uses them in the ticket. Say *what* changes for the user and *how we know it's done*, not how
it will be coded.

- Title: what changes, 5–12 words. "Let users reset their password from the login page", not
  "Impl pwd reset flow (auth svc)".
- Description: 2–4 sentences — who it's for, what they can do afterwards, anything out of scope.
- Acceptance criteria ("done when"): a short list of things anyone can check, e.g. "A reset link arrives by
  e-mail within a minute." If `quality.acceptanceCriteriaFormat` is `gherkin`, write each one as
  "Given <context>, when <action>, then <what anyone can see>" — e.g. "Given I forgot my password, when I ask
  for a reset, then a reset link arrives by e-mail within a minute." The preview warns if one doesn't.

## Board changes and approval

Set in `policies.yaml` → `startWork.approval`:

| Change | Default | Why |
|---|---|---|
| Move to "started" state (`update_state`) | auto | It is the developer's own ticket and their own decision |
| Assign to me / move into sprint (`update_fields`) | auto | Same |
| "Work started on branch …" comment (`add_comment`) — off by default, `startWork.comment: true` turns it on | auto | Same |
| Create a new ticket (`create_work_item`) | **required** | A new ticket is visible to the whole team — show the draft first |

`mode: read-only` still blocks every write. Every run is a preview unless `--execute` is passed.

## Steps — existing ticket

1. **Find the ticket.** If the user gave no ID, list their open tickets in the current sprint:
   ```bash
   sage start            # add --all-sprints to look wider
   ```
   Show the list; let them pick. Never pick for them.
2. **Preview.**
   ```bash
   sage start --id <N> [--commit-type fix] [--scope <area>]
   ```
   Read the result out in plain words: what will change on the board, the branch name, and any "Heads up"
   warnings (blocked, no acceptance criteria, no estimate).
   - **User Story:** starting a story also starts its child Tasks (assign, sprint, "started"). To keep the
     branch on the Task, run the story with `--no-branch` (the "Branch name" line is then only a suggestion),
     then `sage start --id <task> --execute` for the branch.
   - **Stopped:** finished or removed tickets are refused — offer to create a follow-up ticket instead.
     A ticket that belongs to someone else is refused — suggest they check with that person; only pass
     `--take` if the user says so.
   - **Dirty tree on another ticket's branch:** if the preview says "uncommitted changes" and the current
     branch belongs to a different ticket, do not run `--execute` with a branch yet. Ask the user: stash
     first, carry the changes over, or no branch. A story run with `--no-branch` is still safe to do first.
2a. **Offer related work.** Before you run it, look for work that belongs in the same branch, PR or Task:
   - the ticket's own `related` links (`az boards work-item relation show --id <N>`, or the snapshot's
     `links` of kind `related`) that are still open;
   - if the team keeps a local backlog (`localBacklog.path`), the item that carries this ticket
     (`- **ado:** #<N>` or its `b-<id>` tag) and the open items in its `- **related:**` line, with their
     `ado:` numbers.
   List them in one short table (id, title, state, why related). Ask which ones to take on with this ticket.
   Never pick for the user. For each one taken: start its ticket too (`sage start --id <M>`, `--no-branch`
   so the branch stays on this ticket), and note it on this ticket in the start comment. If nothing is
   related, say so in one line and go on.
3. **Do it.** Because start-work board changes are auto-approved, run it straight away unless the preview
   showed a warning the user should decide on:
   ```bash
   sage start --id <N> --execute
   ```
4. **Report** using the template below, including the suggested commit message.

## Steps — new ticket

1. **Understand the work.** From the user's description, decide the type:
   - something is broken or behaves wrongly → **Bug** (branch type `fix`). One Bug item only — never a
     User Story + Task for a bug. Parent it to the existing User Story for that area.
   - a small, concrete piece of a larger item → **Task** (ask for or suggest a `--parent`)
   - a spike (time-boxed research to answer a question before the real work) → **Task** under the User
     Story it serves (`--parent <story>`, step 1a), never a User Story of its own. Start the title with
     `Spike: ` and write it as the question to answer. Put the time box in the description. Branch type
     `chore`, so pass `--commit-type chore`. The outcome of a spike is research, not shipped code:
     - **Findings report (always):** post the findings as a comment on the spike Task — the answer, the
       options looked at, the recommendation, and links to sources. A long report can go to an ADR or a
       wiki page; then link it in the comment.
     - **Follow-up Task (only if the findings show work to do):** draft it under the same User Story
       (step 2 onwards), show it, and create it only after the user approves. Link it in the findings
       comment. If no work follows, say so in the findings.
     - Acceptance criteria: "Findings posted on this Task; follow-up Task created, or 'no follow-up' stated."
   - new value for users, needs its own acceptance criteria → **Product Backlog Item** (or the process's
     requirement type, e.g. User Story)
   If it is not clear whether the work is a Bug or a Task, **ask the user. Do not guess.**
   Tell the user which type you chose and why, in one line; they confirm or change it.
1a. **Reuse an existing User Story first.** Before you propose a new User Story, list the open User Stories
   under the matching Feature: `sage item find --parent <feature> --wi-type "User Story"` (use the
   process's requirement type; add `--text "..."` to rank them). Never use a Task or Bug as the parent. Also
   check the area, title words and `b-<id>` tag. If one covers the work, create only a
   **Task** (or **Bug**) with `--parent <that story>`. Propose a new User Story (plus its child Task) only
   when no existing story fits.
1b. **Check the Feature state.** Add work under a Feature (or User Story) only if it is not Closed, Resolved
   or Removed. If the fitting Feature is Closed or Resolved, draft a **new Feature** under the same Epic, then
   the User Story + Task (or Bug) under it. Do not reopen the closed Feature. Show the draft before you create
   it. Never create an Epic without the user's approval. Every type in `workItems.requireParent` needs a
   parent of a type in `workItems.hierarchy`. A new Feature therefore needs an Epic: pick an open Epic, or
   draft a new Epic and create it only after the user approves. Never offer "no parent" for such a type.
   A new parent of work that is already started starts in the started state
   (`workItems.transitions.workStarted`). Never leave a parent in a Proposed state while a child is in
   progress or done. To move a ticket under another parent, use `sage item parent --id <N> --parent <M>`.
1c. **Extend before you add.** Search the open tickets in the matching area (title words, error text, file
   paths, `b-<id>` tag) and, if the team keeps a local backlog (`localBacklog.path`), its open items. If one
   already covers the work, propose to start that ticket (or add the new detail to it as a comment) instead
   of a new one. If one covers it only in part, show it and let the user choose: extend it, or create a new
   ticket and link the two.
2. **Draft** title, description and acceptance criteria in plain language (rules above). Show the draft.
   **No ticket without proper information.** The description says what the work is, why it is needed and
   who it is for (≥ `thresholds.minDescriptionLength` characters; `sage start --new` and the executor
   refuse shorter ones). Take it from the user's words, the backlog item or the parent story. If you do not
   fully understand the work — purpose, scope, expected behaviour or "done when" — **ask the user before you
   draft. Never assume or fill gaps with guesses.**
3. **Preview** (checks for look-alike tickets):
   ```bash
   sage start --new --wi-type "<Type>" --title "<title>" --description "<desc>" --ac "<done when>" [--parent <N>] [--area "<Project\Area>"] [--local-id <id>]
   ```
   A Task has no acceptance-criteria field: SAGE writes `--ac` into its description under "Done when:".
   Do not put the same "Done when" text in `--description` too, or the ticket shows it twice.
   Pass `--area` when the ticket belongs to an area other than the project's default (for example the area
   of its parent). Without it, Azure DevOps uses the default area.
   If the team keeps a local backlog file (`localBacklog.path`) and the work is an item in it, pass
   `--local-id <id>`: after creating the ticket SAGE writes its number under that item (`- **ado:** #<N>`). The
   preview warns when a local backlog is set but no `--local-id` was given. `--local-id` also works with
   `--id <N>` to link an existing ticket.
   If it says the ticket looks like an existing one, show both and ask: start the existing one
   (`--id <that id>`), or create anyway (`--force`).
4. **Create after explicit approval.** Only after the user approves the draft:
   ```bash
   sage start --new ... --approve A-001 --execute
   ```
   This creates the ticket and then runs the "existing ticket" steps on it in the same call.
4a. **Link related tickets.** After it is created, find open tickets that touch the same module or file,
   block or unblock it, or follow up the same work. Propose an `add_link` action of kind `related` for each
   one (with evidence), and apply only the ones the user approves. With a local backlog, also add the ids
   to the `- **related:**` line of both items.
5. **Report.**

## Branch and commit conventions

- Branch: `<dev>/<type>/<id>-<slug>`, e.g. `alex/feat/1234-add-login-page`. `<dev>` is
  `startWork.devName` or the first word of the person's Azure DevOps name, lowercased; `--dev <name>`
  overrides. `<type>` is a [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) type:
  `Bug` → `fix`, everything else → `feat`, `--commit-type` overrides.
- The branch is created from the freshly fetched default branch, or switched to if it already exists.
  Uncommitted changes are carried over, never discarded. SAGE never pushes, resets or deletes branches.
- Suggested commit message: `<type>(<scope>): <description>` with footer `Refs: AB#<id>` — this also links
  the commit to the ticket in Azure DevOps.

## Output template

```
Started #1234 "Add a login page" (Task)
- Board: To Do → In Progress · assigned to you · in Sprint 14 · comment added
- Branch: alex/feat/1234-add-a-login-page (created from origin/main)
- Heads up: no estimate yet
Suggested first commit:
  feat(auth): add a login page

  Refs: AB#1234
```

## Failure handling

- "could not tell which state means started" → the process states were not discovered; the state is left
  alone. Suggest setting `workItems.transitions.workStarted` in config. Never guess a state name.
- "could not tell who you are" → the ticket is not assigned; check `sage doctor` / sign-in.
- Branch "failed" (conflicts, not a git repo, no default branch) → board changes still happened; tell the
  user what to fix and that they can re-run `sage start --id <N> --execute` (it is safe to repeat).
- Exit code 2 → integration error; show the message (no secrets), suggest `sage doctor`.
