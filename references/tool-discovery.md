# Tool Discovery

Run this at the start of a SAGE session (once), before collecting data.

## Step 1 — Look for Azure DevOps MCP tools

1. Review the tools available in the current session (including deferred tools, if your client lists them
   by name only — load their schemas before use).
2. Candidates: names or descriptions containing `azure`, `devops`, `ado`, `boards`, `workitem` / `work_item`,
   `wiql`, `iteration`, `sprint`, `pull_request`, `repo`, `wiki`.
3. For each candidate, read the input schema: required parameters (organization, project, IDs), and what it
   returns. Classify each as **read** or **write**.
4. Confirm with one cheap read call (e.g. get a known work item, list iterations).
5. If nothing matches, there is no MCP path. **Do not guess tool names** (e.g. do not call a tool you have
   not seen in the tool list) and do not tell the user one exists.

## Step 2 — Run the engine doctor

```bash
node "<skill-dir>/scripts/sage.js" doctor
```

Interpret the output:

| Doctor reports | Meaning | Action |
|---|---|---|
| Node version < 18.17 | Engine cannot run | Ask user to upgrade Node |
| git not found / not a repo | No git analysis | Continue Boards-only; note the gap |
| Config not found / placeholders | `azureDevOps.*` not configured | `sage init`, help fill `.sage/config.yaml` |
| Config errors | Invalid mode / auth method / regex | Fix the named key |
| PAT env var set | PAT transport will be used (`auto`) | Fine; verify scopes if 403 |
| Azure CLI token OK | Azure CLI transport | Preferred when no PAT |
| Azure CLI cannot issue token | Not signed in | Ask the user to run `az login` |
| Connectivity HTTP 401/403/404 | Auth / permission / name problem | See SKILL.md error table |
| Team / repo / wiki not set | Sprint, PR, wiki features limited | Ask for the names or accept gaps |

## Step 3 — Choose the path

```
MCP tools found and working?            → MCP path (build snapshot, --snapshot)
else doctor: live connectivity OK?      → engine live path (sage collect / sage <cmd>)
else wiki localPath / local docs?       → git-only + local wiki analysis
else                                     → mock / git-only, report everything missing
```

You may combine paths: e.g. MCP for Boards plus local `git` from `sage collect`.

## Step 4 — Tell the user

One line: which path is used, what is unavailable, and what that means for the results. Example:
"Using Azure CLI auth against `<your-org>/<your-project>`; wiki not configured, so documentation drift is
checked against repo docs only."

## Never

- Invent tool names, parameters, organization/project names, or IDs.
- Ask the user to paste a PAT into the chat.
- Silently fall back to mock data and present it as real.
