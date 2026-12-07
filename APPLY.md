# APPLY.md — installing the issue-flow plugin into this project

You are an agent installing the `issue-flow` plugin into the repo you're running in. Goal: the
core commands `/issue-flow:plan-issue`, `/issue-flow:work-on-issue`, `/issue-flow:report`,
`/issue-flow:push-to-prod`, `/issue-flow:batch-work` (and, optionally, `/issue-flow:spec-to-issues` on top of Spec Kit, the BDD and deploy-verification helpers) run end-to-end against this repo's GitHub, driven by a per-project
`.claude/flow.config.md`. Work through the phases in order. Where a value isn't inferable from the
repo, **ask the user** (questions are batched in Phase 1) — don't invent project facts.

> The command bodies are stack-agnostic and read `.claude/flow.config.md` at runtime. So the bulk
> of "adapting to this project" is **writing that one config file correctly** — not editing commands.

---

## Phase 0 — Preconditions

1. **Git + GitHub remote.** `git remote get-url origin` must be a GitHub repo. No GitHub remote →
   stop and tell the user; the whole flow is GitHub-issue/PR based.
2. **Two long-lived branches.** This flow assumes a GitFlow split (integration + production). Detect
   candidates with `git branch -a` and `git remote show origin` (its "HEAD branch" is the default,
   usually the prod branch). Common pairs: `develop`/`main`, `dev`/`main`. Confirm in Phase 1.
3. **Existing files.** Note whether `.claude/`, `.mcp.json`, `CLAUDE.md`, `.github/` already exist —
   you'll merge, not overwrite.
4. **Windows.** The commands' fenced ```bash blocks are written for a POSIX shell. On Windows, run them
   through the **Bash tool (Git Bash)**, never through PowerShell: the permission rules are `Bash(...)`
   rules, and PowerShell parses `&&`, `$VAR`, quotes and here-strings differently. Two more settings
   save trouble later:
   - `git config core.longpaths true` in the repo. The BDD steps create worktrees under
     `.issue-flow/worktrees/` and install `node_modules` there, which easily passes Windows' 260-character
     path limit.
   - Commit messages: in PowerShell 5.1, `git commit -m @'…'@` breaks on double quotes inside the message
     (they reach git unescaped). Write the message to a file and use `git commit -F <file>` instead. The
     commands themselves only commit from the Bash tool, where `-m` with a heredoc is fine.

## Phase 1 — Gather the per-project values (ask the user once)

These become `.claude/flow.config.md`. Ask them together, with best-guess defaults filled in:

| Value | For | Default guess |
|---|---|---|
| `DEV_BRANCH` | integration branch; PRs target it; work-on-issue branches from it | the non-prod long-lived branch (often `develop`) |
| `PROD_BRANCH` | release target; push-to-prod merges into it | the default branch (often `main`) |
| Gate commands | the exact lint/type/test/build commands the flow runs | infer from the repo (Phase 2) and confirm |
| Separate frontend suite? | whether to keep the `FE_*` gates | presence of `frontend/`, a `package.json` with a `build` script |
| `FE_PATHS` | paths whose changes run the `FE_*` gates | the frontend package dir (e.g. `frontend/`), or `none` |
| `E2E_PATH` / `E2E_CMD` | where e2e tests live and the command that runs only them, or `none` for both | detect a `tests/e2e/`-like dir and the runner the repo already uses for it |
| `CI_CHECK_NAME` | the PR check the flow waits on before merge | the check name in the repo's CI workflow (often `CI`) |
| `CODE_REVIEW_SKILL` / `SECURITY_REVIEW` | review steps in work-on-issue, or `none` | `code-review:code-review` / `/security-review` if those skills exist, else `none` |
| `AUTO_MERGE` | hand the merge to GitHub so the flow survives a dead session | **`false`** until Phase 6.5 is done; then `true` |
| `TEST_JUDGE` / `TEST_JUDGE_MODEL` | the step-3.6 judge accepts an existing-test edit the issue's requirements call for and escalates the rest; `off` = every such edit asks | `on` / `opus` |
| `TEST_PROTECTED_PATHS` | test globs that always need a human, judge or not | ask: auth / permissions / billing / migrations tests, if any |
| `DECISION_JUDGE` / `DECISION_JUDGE_MODEL` / `CI_CHANGES` | an isolated judge settles technical spec questions without a stop and records them; product questions still reach the user. `CI_CHANGES: judge` lets an issue's AC-required CI edit through, within limits | `on` / `opus` / `judge` while `ISSUE_AUTHOR_GATE` is `on`, else `ask` |
| `SPEC_TESTS` / `SPEC_AUTHOR_MODEL` / `SPEC_MUTATION` | spec-driven tests: an isolated author writes frozen, traceable tests from the issue's spec; mutation survivors go back to that author | `on` (issues without a spec get one auto-drafted; `confirm` to approve drafts, `existing` to skip them) / `opus` / `on` (mutation self-skips while `MUTATION_*` tools are `none`) |
| `BATCH_PARALLEL` / `WORKTREE_SETUP_CMD` | how many `/batch-work` issues run at once, each in its own worktree, and the command that prepares a fresh worktree (`{slot}` = 1..N) | `1` / `none`; above 1 only with a setup command that gives each slot its own ports and DB |
| `BATCH_SPEC_PHASE` | `/batch-work` writes every issue's spec tests up front (Step A2), so related issues are read together and the author's questions come before the night | `on` |
| `SPEC_MUTATION_BATCH` | `/batch-work` override of `SPEC_MUTATION` per task (`on` / `risk` / `off`; `off` = leave mutation to a scheduled whole-project `/mutation-test`) | `risk` |
| `BACKLOG_LABEL` | label marking "needed, but not now" | `status:backlog` |
| `PROD_ACTION_LABEL` | label marking "needs a manual prod step"; blank disables the release gate | `prod:action-required` |
| `ISSUE_AUTHOR_GATE` | `/work-on-issue` and `/batch-work` refuse to start autonomous work on an issue whose author is not `OWNER` / `MEMBER` / `COLLABORATOR` until the user says so | **`on`**, always on a public repo (anyone can open an issue there). `off` only on a private repo where every issue author already has write access |
| `DEPLOY_VERIFY` | whether to poll a deploy after merge | default **`none`** unless the user has a deploy to verify |
| `USER_LANGUAGE` | language of the commands' user-facing chat | ask; default English |
| BDD regression? | whether to set up Phase 7.6 (`BDD_*` keys); where the app runs locally, and whether a deployed dev env exists | ask; default `BDD: off` |
| Spec Kit for large features? | whether to set up Phase 7.5 (`SPECS_DIR`, `EPIC_LABEL`) | ask; default no. Keep the keys at their defaults either way |

## Phase 2 — Detect the stack's gate commands

Find this repo's real green-before-PR commands (don't keep the Python/uv defaults unless they're right):

- **Python + uv**: `pyproject.toml` + `uv.lock` → `uv run pytest`, `uv run ruff check .`, `uv run mypy`.
- **Python + poetry/pip**: `poetry run pytest` / `pytest`, `ruff`/`flake8`, `mypy`.
- **Node/TS**: `package.json` scripts → `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` (or `pnpm`/`yarn`).
- **Go**: `go test ./...`, `go vet ./...`, `golangci-lint run`.
- **Rust**: `cargo test`, `cargo clippy`, `cargo fmt --check`.

## Phase 3 — Install the plugin

1. **Add the marketplace** (from the git repo where this kit was published):
   ```
   /plugin marketplace add <owner>/<marketplace-repo>      # GitHub shorthand
   # or: /plugin marketplace add https://gitlab.com/<...>.git
   ```
2. **Install the plugin** (scope `project` so it's committed for the whole team, or `user` for just you):
   ```
   /plugin install issue-flow@issue-flow-marketplace --scope project
   ```
3. Confirm the plugin's commands appear (`/issue-flow:plan-issue`, `/issue-flow:work-on-issue`, … — eleven in all). If you edited the marketplace in
   the same session, run `/reload-plugins`.

> Alternative without a marketplace (local testing only): `claude --plugin-dir <path>/plugins/issue-flow`.

## Phase 4 — Write `.claude/flow.config.md`

Copy `templates/flow.config.example.md` → `.claude/flow.config.md` and fill in every key from Phase 1–2.
**Do not delete keys the project does not need — set them to `none`.** A key that is absent means "not
configured": the commands skip that step with a visible `⚠ … is not set` warning in every PR and report,
and `DEV_BRANCH` / `TEST_CMD` / `CI_CHECK_NAME` stop the merging commands outright. So: the `FE_*` gates and
`FE_PATHS` → `none` if there's no separate frontend; `E2E_PATH` and `E2E_CMD` → `none` if there's no e2e
suite; `DEPLOY_VERIFY: none` unless wiring a deploy check; a gate the stack does not have → `none`.
Never fill a key with a command the repo cannot run yet. **This file is the only per-project coupling** —
keep the `KEY: value` names exactly as written (the commands look them up by key).

## Phase 5 — Install the GitHub infra + supporting files

Copy from `templates/` into the repo (merge where a file exists):

1. **GitHub** → `.github/`
   - `github/ISSUE_TEMPLATE/{feature_request,bug_report,config}.yml`
   - `github/pull_request_template.md` — adjust the checklist gate names to this repo's commands
   - `github/workflows/ci.example.yml` → `.github/workflows/ci.yml` **only if the repo has no CI yet**;
     strip it to this project's stack and Phase-2 commands (see Phase 6.3)
   - In `bug_report.yml`, change the **Environment** description (`Python, Django, Node, OS`) to this
     project's real runtime.
2. **MCP** → merge `github.mcp.json`'s `github` server into the repo's `.mcp.json` (create if absent).
   Pick an env-var name for the PAT and reference it as `${...}` — never inline the token.
3. **Settings** → merge `settings.example.json` into `.claude/settings.json`. Trim the `Bash(...)`
   tooling allow-entries to the Phase-2 commands; keep the git + `mcp__github__*` entries, and keep the
   whole `deny` and `ask` lists. Besides force pushes and destructive git/`rm` forms, they stop the file
   tools from reading `~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.git-credentials`, `~/.netrc` and `.env` /
   `.env.*` files (`.env.example`, `.env.sample` and `.env.template` stay readable), stop edits to
   `.claude/settings*.json` and `.mcp.json`, and make every edit under `.github/workflows/` ask first.
   On Windows the GitHub CLI keeps its token under `%APPDATA%\GitHub CLI`, so add
   `Read(~/AppData/Roaming/GitHub CLI/**)` there. Once the deny list is active, the agent cannot edit
   the settings file any more: later changes to it are made by hand. `WebFetch` stays allowed for every
   domain; to narrow it, replace the bare `WebFetch` entry with `WebFetch(domain:<host>)` entries for
   the hosts the project needs.
4. **CLAUDE.md** → merge `CLAUDE.snippet.md`'s sections into the repo's `CLAUDE.md` (create if absent).
   The snippet points at `.claude/flow.config.md` for the moving parts, so little to substitute.
5. **`.issue-flow/`** — the flow's own working directory in the repo:
   - copy `templates/trace-hook.mjs` and `templates/trace-report.mjs` → `.issue-flow/` and commit them. The `hooks`
     block of `settings.example.json` runs the first after every tool call (sub-agents included) and writes
     `.issue-flow/logs/trace-<session>.jsonl`; the second reads that file (or, best effort, an old session's
     transcript directory under `~/.claude/projects/`) and prints the agent tree, the time split, the slowest
     calls, the commands repeated on unchanged code, and token use per agent, role, model and issue (from the session's
     transcripts): `node .issue-flow/trace-report.mjs <file> [--batch <batch log>] [--transcripts <session dir>]`.
     Copy the `hooks` block into `.claude/settings.json` by hand, like the permissions;
   - copy `templates/spec-trace.mjs` → `.issue-flow/spec-trace.mjs` and commit it. `/work-on-issue` step 3.9
     runs it (`Bash(node .issue-flow/spec-trace.mjs:*)` in the settings). If you adapt the test pathspecs of
     step 3.6 to this project, edit the `TESTS` array at the top of the script the same way;
   - add these three lines to the repo's `.gitignore`:
     ```
     .issue-flow/scratch/
     .issue-flow/worktrees/
     .issue-flow/logs/
     ```
     `logs/` holds `/batch-work`'s run logs (JSONL, one per batch, for timing analysis). `scratch/` holds the issue body step 3.9 reads. `worktrees/` holds the clean `DEV_BRANCH` worktrees the
     BDD steps create (`/work-on-issue` 3.5b, `/push-to-prod` 3.5 `local`), and `/batch-work`'s slot worktrees
     (`batch-s<k>`, when the harness cannot make a worktree itself). They stay inside the project, so
     working there needs no extra permission and no `permissions.additionalDirectories` entry. If the
     project's test runner scans dot-directories (Jest, Vitest), exclude `.issue-flow/` from it, so a
     worktree that exists during a BDD run is never collected as tests.

## Phase 6 — GitHub-side wiring (needs `gh` + admin on the repo)

1. **Issue labels** (the templates apply `type:feature` / `type:bug`; the other three are used by the flow itself):
   ```bash
   gh label create "type:feature"  --color 1d76db --force
   gh label create "type:bug"      --color d73a4a --force
   gh label create "status:backlog" --color ededed --force --description "Needed, but not scheduled yet"
   gh label create "needs-decision" --color fbca04 --force --description "Parked by /batch-work - waiting on a human decision"
   gh label create "prod:action-required" --color b60205 --force --description "Needs a manual step in production before/after release"
   gh label create "type:epic"     --color 5319e7 --force --description "Feature epic from a Spec Kit spec; worked via its sub-issues"   # only with Phase 7.5
   ```
   `status:backlog` is applied by `/plan-issue` and removed by `/work-on-issue` step 1.5;
   `needs-decision` is applied by `/batch-work` when it parks a PR instead of stalling the batch;
   `prod:action-required` marks an issue whose `## Prod checklist` (env vars, secrets, infra settings,
   one-off scripts) `/push-to-prod` must see done before it deploys.
2. **PAT for the GitHub MCP server** — token with issue/PR/contents read-write (classic: `repo` +
   `read:org`; or fine-grained scoped to this repo). Put it in the env var referenced in `.mcp.json`.
   Verify the MCP server connects before relying on it.
3. **CI named `CI_CHECK_NAME`.** The flow will not merge without a green check, so this is
   load-bearing. The repo needs a workflow on `pull_request` for `DEV_BRANCH` and `PROD_BRANCH`
   running the Phase-2 gate commands. If none exists, adapt
   `templates/github/workflows/ci.example.yml` (delete the stacks that don't apply).

   Three names must agree, or the flow waits on a check that never reports: the **job name** in the
   workflow, `CI_CHECK_NAME` in flow.config, and the required check in branch protection (Phase 6.5).
   A matrix reports as `CI (3.12)`, `CI (20)`, … — then those are the names, not a bare `CI`.
   Confirm with `gh pr checks <PR>` on a throwaway PR before relying on it.
4. **Project board (optional).** The flow uses GitHub's **default three columns — Todo / In Progress
   / Done** — and no custom Action. Two of the three moves are GitHub's own built-in project
   workflows; only "work has started" has no native trigger, so the command does that one itself.

   Create a Project (board layout), keep the default `Status` field, and enable these built-in
   workflows under Project → ⋯ → Workflows:

   | Workflow | Configure as | Effect |
   |---|---|---|
   | Auto-add to project | filter `is:issue is:open` | new issues appear without manual adds |
   | Item added to project | Status → **Todo** | they land in Todo |
   | Item closed | Status → **Done** | the flow closes the issue after the merge → Done |
   | Auto-archive items | filter `is:issue is:closed reason:"not-planned"` | cancelled work leaves the board, the issue survives |

   Then, to let `/issue-flow:work-on-issue` flip the card to **In Progress** at step 1.5, fill the
   `## Project board` block in `.claude/flow.config.md` with three IDs read from the board:

   ```bash
   gh auth refresh -s project    # the read below needs the project scope
   gh api graphql -f query='
     query($login:String!,$number:Int!){
       user(login:$login){ projectV2(number:$number){
         id
         fields(first:20){ nodes{ ... on ProjectV2SingleSelectField{ id name options{ id name } } } }
       } } }' -F login="<gh-login>" -F number=<project-number>
   ```

   `projectV2.id` → `PROJECT_ID`; the `Status` field's id → `STATUS_FIELD_ID`; its **In Progress**
   option id → `OPTION_IN_PROGRESS`. (Use `organization(login:...)` for an org project.) The move is
   best-effort and self-skips if any of the three is blank — no repo variables, no bot token, nothing
   to install.

   **Two states deliberately live outside the board:**
   - *not scheduled* → the `status:backlog` label, with the Todo view filtered `-label:status:backlog`.
     A Backlog column would fight the built-in "Item added → Todo" workflow.
   - *cancelled* → close the issue as **not planned** (`gh issue close <N> --reason "not planned"`).
     `state_reason` is a native field, so a Cancelled column would just duplicate it — and would
     accumulate forever. Auto-archive takes the card off the board; the issue is never deleted and
     stays searchable as `is:closed reason:"not planned"`.

   There is no **Develop** or **Production** column either: *merged but not yet live* is the open
   `DEV_BRANCH → PROD_BRANCH` release PR (it lists exactly those issues), and *shipped* is git history.
   That is why this kit no longer ships a `project-status.yml` — the board needs no bespoke automation,
   no `PROJECTS_TOKEN` secret, and no repo variables.

## Phase 6.5 — Auto-merge (needed for `AUTO_MERGE: true`)

Without this, the flow can only merge while the agent is alive — so a cloud/web session that goes
dormant during the CI wait leaves the PR hanging until someone pokes it. With it, GitHub performs the
merge itself when the required checks pass.

Two settings, and **both are mandatory**:

1. **Allow auto-merge** — repo Settings → General → Pull Requests → check *Allow auto-merge*
   (`gh api -X PATCH repos/<OWNER>/<REPO> -F allow_auto_merge=true`).
2. **Required status checks on `DEV_BRANCH`** (and on `PROD_BRANCH` if you use `/push-to-prod`),
   listing `CI_CHECK_NAME` — via Settings → Branches → branch protection rule, or a ruleset.

> ⚠ **Step 2 is the safety property, not a nicety.** `gh pr merge --auto` defers the merge *only*
> because a required check is pending. On a branch with **no** required checks, the same command
> merges **immediately** — so enabling `AUTO_MERGE: true` without step 2 does not speed the flow up,
> it removes the CI gate. The commands detect this after the fact (they read the PR right after arming
> and warn if it merged while CI was still pending), but detection is not prevention: verify it here.

Check what is currently required:

```bash
gh api repos/<OWNER>/<REPO>/branches/<DEV_BRANCH>/protection/required_status_checks --jq '.contexts'
```

An empty list or a 404 means step 2 is not done — leave `AUTO_MERGE: false` in flow.config until it is.

## Phase 7 — Deploy verification (only if `DEPLOY_VERIFY` ≠ `none`)

The plugin ships `/issue-flow:verify-deploy` for **Dokploy**-hosted backends whose health endpoint
exposes the running git SHA. To enable it: set `DEPLOY_VERIFY: dokploy`, `DEPLOY_VERIFY_SKILL:
/issue-flow:verify-deploy`, and fill the `DEPLOY_*` target keys (app ids, health URLs, base URLs) plus
the optional `LOGS_*` / `PLAYWRIGHT_*` keys in `.claude/flow.config.md` — those targets are per-project
and never live in the marketplace. For a **non-Dokploy** platform, write a project-local
`.claude/commands/verify-deploy.md` instead and point `DEPLOY_VERIFY_SKILL` at it. Otherwise leave
`DEPLOY_VERIFY: none` and the deploy steps self-skip.

`verify-deploy` runs unattended as a sub-agent, so pre-approve what it calls, or it stalls on a prompt
nobody answers. Merge these into `.claude/settings.json` (`allow`, then `deny`). The deny entries are the
Dokploy tools that echo runtime secrets. The command never calls them, and the rules make sure of it.
The `curl` and `export` rules are pinned to the exact command text, so that `curl` can only reach your own
endpoints: replace every `<…>` placeholder with its value from flow.config, and write one copy of each rule
per environment (`<ENV>` = `DEV`, then `PROD`). For example
`Bash(curl -fsSL --retry 6 --retry-delay 30 --retry-all-errors https://api.example.com/api/health/)`.
Drop the logs rule when `LOGS_ENDPOINT_PATH` is `none`, and the export and `git restore` rules unless `PLAYWRIGHT_ENABLED: true`. The `git restore` rule is pinned to the one tracked spec file step 3.5 rewrites and puts back (only after checking it had no uncommitted changes); the base settings no longer allow `git restore` at all, because a broad rule would also allow discarding every uncommitted change in the tree.
`Bash(sleep 30)` is the 30-second background wait between deploy polls (foreground `sleep` is blocked):

```json
"allow": [
  "Bash(curl -fsSL --retry 6 --retry-delay 30 --retry-all-errors <DEPLOY_<ENV>_HEALTH_URL>)",
  "Bash(curl -s -H \"X-Logs-Token: $<LOGS_TOKEN_ENV>\" \"<DEPLOY_<ENV>_BASE_URL><LOGS_ENDPOINT_PATH>?tail=200&level=ERROR\")",
  "Bash(export <PLAYWRIGHT_BASE_URL_ENV>=<DEPLOY_<ENV>_BASE_URL>)",
  "Bash(sleep 30)",
  "Bash(git restore -- <PLAYWRIGHT_DIR>/<PLAYWRIGHT_SPEC>)",
  "mcp__dokploy__project-all",
  "mcp__dokploy__deployment-all",
  "mcp__dokploy__application-readLogs"
],
"deny": [
  "mcp__dokploy__application-one",
  "mcp__dokploy__application-saveEnvironment",
  "mcp__dokploy__domain-byApplicationId"
]
```

`/issue-flow:mutation-test` (manual-only) is also shipped and works with any mutation tool: set
`MUTATION_<SLOT>_TOOL`, the run command `MUTATION_<SLOT>_CMD` (with `{scope}`), optionally
`MUTATION_<SLOT>_RESULTS_CMD`, and the default scope in flow.config (examples for mutmut, Stryker and PIT
are in the template), or leave the tools `none` to disable it. A tool named without a command is reported
as not configured; the command never guesses one.

## Phase 7.5 — Spec Kit for large features (optional; ask the user)

For a feature too big for one issue, design happens in [GitHub Spec Kit](https://github.com/github/spec-kit)
and delivery stays in issue-flow:

```
/speckit-constitution (once) → /speckit-specify → /speckit-clarify → /speckit-plan
   → /issue-flow:spec-to-issues    epic + one sub-issue per user story; specs/NNN-*/ merged to DEV_BRANCH as a docs PR
   → /issue-flow:batch-work <EPIC> each story: isolated spec tests → TDD → PR → merge → report
```

Small tasks and bugs keep going through `/issue-flow:plan-issue`. Install only if the user wants this route.

1. **Install the CLI** (needs `uv`; pin a release, the latest is shown on the repo's Releases page):
   ```bash
   uv tool install specify-cli --from git+https://github.com/github/spec-kit.git@v1.4.5
   ```
2. **Initialize in this repo** with the Claude Code integration. The skills land in `.claude/skills/speckit-*/`
   and are invoked as `/speckit-specify` etc. `--no-model-invocation` keeps their descriptions out of
   Claude's context. They are run by hand, so nothing is lost. Use `--script ps` on Windows without bash.
   ```bash
   specify init --here --force --integration claude --integration-options="--no-model-invocation"
   ```
3. **Do NOT install the `git` extension** (`specify extension add git`). It is not installed by default, and
   it would create a `NNN-feature` branch on every `/speckit-specify`, which collides with issue-flow's
   branch-per-issue from `DEV_BRANCH`. Without it, Spec Kit tracks the active feature in
   `.specify/feature.json`, which `specify init` already gitignores. Do not install the `github` extension
   either: its `taskstoissues` creates one title-only issue per task, which is far too fine-grained for an
   issue that is one PR.
4. **Install the issue-flow spec template** as a project-local override, which Spec Kit resolves ahead
   of its core template:
   ```bash
   mkdir -p .specify/templates/overrides
   cp <marketplace>/templates/speckit/spec-template.md .specify/templates/overrides/spec-template.md
   ```
   It numbers acceptance scenarios `AC-n` across the feature, gives edge cases `EDGE-n` IDs with a story
   scope, adds `RISK-n` / `INV-n` sections and a per-story `Depends on`. `/issue-flow:spec-to-issues`
   normalizes a spec written without it too, so the override is recommended, not required.
5. **Constitution.** Run `/speckit-constitution` with the user. Make sure it does not contradict the flow,
   and suggest including these principles:
   - "Tests that define done are written from the spec by an isolated author before the code, and the implementer does not edit them."
   - "Every change lands through a GitHub issue and a PR into `<DEV_BRANCH>` with green CI."

   The code-review sub-agent in `/work-on-issue` reads `.specify/memory/constitution.md` and treats a
   violated MUST principle as an in-scope finding.
6. **Not used:** `/speckit-tasks`, `/speckit-implement`, `/speckit-converge`, `/speckit-analyze` (it
   requires `tasks.md`; `/issue-flow:spec-to-issues` does its own cross-artifact check instead).
   `/speckit-checklist` is fine to use, because the bridge refuses to issue a spec with unchecked
   checklist items unless the user waives them.
7. **Config + label:** keep `SPECS_DIR: specs` and `EPIC_LABEL: type:epic` in `.claude/flow.config.md`, and
   create the `type:epic` label (Phase 6.1).

## Phase 7.6 — BDD regression with playwright-bdd (optional; ask the user)

Acceptance criteria are always Given/When/Then. With this phase they also become a **living regression**:
one Gherkin scenario per AC, written by the isolated spec-test author and frozen, organized by product area,
and run with [playwright-bdd](https://vitalets.github.io/playwright-bdd/). Every Given/When/Then step of a
UI scenario attaches a screenshot to the HTML report: the state before, the action, the result. That
report, plus `bdd-trace.mjs`'s requirement → scenario → result table, is the evidence trail.

| When | What runs | Where the evidence goes |
|---|---|---|
| `/work-on-issue` (each PR) | this issue's scenarios + the areas it touches (`BDD_PR_SCOPE`), locally | `BDD_DIR/bdd-reports/pr-<N>-<sha>/` (local), summary in the PR and the report comment |
| `/batch-work` with `BDD_BATCH_SCOPE: deferred` | each PR: only its own scenarios; after the batch: the areas of every merged issue, once, on a clean `DEV_BRANCH` worktree | local; red scenarios in the batch log under *Ждёт решения*, with the issues that touched the area |
| `/batch-work` with `BDD_BATCH_SCOPE: batch` | each PR: nothing; after the batch: every merged issue's own scenarios + the areas they touched, once, on a clean `DEV_BRANCH` worktree | as above |
| `/push-to-prod` (each release) | the **full** regression against the deployed dev env (`BDD_RELEASE_TARGET`); red blocks the release | `index.html` + `report.json` on a GitHub prerelease `regression-<sha7>` (`BDD_PUBLISH`; private repos only unless you opt in), linked from the release PR |
| `/regress` (on demand) | all / an area / an issue / a tag expression, local or dev | local |
| `/bdd-backfill <area>` | pins existing behavior of an area after your sign-off, through an issue + PR | local + PR |

The regression does **not** run in CI on every merge, by design: it is slow, and the release run is the one
that gates production.

1. **Pick `BDD_DIR`.** Use the frontend package if it already has Playwright (e.g. `frontend`), else a new `e2e/`
   with its own `package.json`. Install:
   ```bash
   cd <BDD_DIR>
   npm i -D @playwright/test playwright-bdd@^9.1   # 9.1+: AfterStep also runs after a failed step
   npx playwright install chromium
   ```
2. **Copy the templates** from `templates/bdd/` into `<BDD_DIR>`: `playwright.bdd.config.ts`, `bdd-trace.mjs`, `bdd-shots.mjs` (step screenshots for the UX review),
   `features/steps/fixtures.ts`, `features/CONVENTIONS.md`. In the config, set the local URL and the
   `webServer.command` that starts this app (`npm run dev`, `docker compose up`, …). If the project already has a
   Playwright config for other e2e tests, keep it. The BDD config is separate (`-c playwright.bdd.config.ts`).
3. **Gitignore** in `<BDD_DIR>`: `bdd-reports/`, `.features-gen/`, `test-results/`.
4. **Auth and data.** Most scenarios start with "Given I am signed in as <role>". Add a fixture per role to
   `fixtures.ts` (storage state, or log in through the UI once per worker), and a way to seed data that each
   scenario can call. Reuse what the project's existing e2e tests do, if anything (`PLAYWRIGHT_AUTH_HELPER`).
   Never put credentials in the repo. Reference them by env var name, like `PLAYWRIGHT_CREDS_ENV`.
5. **Smoke scenario.** Write one scenario for the most important journey (`features/<area>/<x>.feature`,
   `@area-<area> @backfill`) and run it:
   ```bash
   BDD_REPORT_DIR=bdd-reports/smoke npx bddgen -c playwright.bdd.config.ts && \
   BDD_REPORT_DIR=bdd-reports/smoke npx playwright test -c playwright.bdd.config.ts
   node bdd-trace.mjs bdd-reports/smoke/report.json
   ```
   Open `bdd-reports/smoke/index.html` and check that there is a screenshot under every Given/When/Then step.
6. **flow.config:** `BDD: on`, plus `BDD_DIR` and the commands. Use `BDD_RELEASE_TARGET: dev` only if
   `DEPLOY_DEV_BASE_URL` is set and that environment auto-deploys `DEV_BRANCH`. Otherwise use `local`.
   `BDD_PUBLISH: release-asset` needs `gh` with `contents: write` on the repo. It is free, and the assets stay
   attached to their prerelease. Release assets are as visible as the repo, and the report's screenshots
   show whatever the test accounts saw, so `/push-to-prod` publishes only on a private (or internal) repo.
   On a public repo it keeps the evidence local unless you set `BDD_PUBLISH: release-asset-public`; set
   that only when the test data is fake and nothing in the screenshots is sensitive. `BDD_PUBLISH: none`
   never publishes. Set `BDD_WORKTREE_PORT` to a port nothing else on this machine uses (default `3999`):
   the clean-worktree runs start their own app on it.
7. **Backfill**, gradually: `/issue-flow:bdd-backfill <area>` for the areas that matter most or change most.
   New work fills the rest by itself.

## Phase 8 — Verify the install

1. The plugin's commands are listed and namespaced (`/issue-flow:…`).
2. `.claude/flow.config.md` exists and every key matches this repo (branches, gate commands).
3. The GitHub MCP server connects (try a read, e.g. list issues).
4. Dry-run: `/issue-flow:plan-issue` a tiny change → `/issue-flow:work-on-issue <N>` → confirm it
   reads flow.config, branches from `DEV_BRANCH`, opens a PR with `Closes #N`, waits for the CI check,
   and `/issue-flow:report` posts one comment. On merge the issue must close and its card reach
   **Done** on its own. Fix any mismatch surfaced here in flow.config (not in the command files —
   those are shared).
5. If `AUTO_MERGE: true`: during that dry-run, confirm the PR was **armed** (GitHub shows
   "auto-merge enabled") and did **not** merge while CI was still pending. An immediate merge means
   Phase 6.5 step 2 is missing — set `AUTO_MERGE: false` and fix branch protection first.
6. Resumability check: interrupt the dry-run while CI is pending, then re-run
   `/issue-flow:work-on-issue <N>`. It must pick up where it left off (report only, if the PR merged
   meanwhile) rather than creating a second branch or PR.
7. If Phase 7.6 was done: in the dry-run issue, the AC are Given/When/Then, and `/work-on-issue` produced a
   `test(spec):` commit with a scenario tagged `@spec-<N>-AC-1`. The PR has a `## BDD evidence` section, and
   `bdd-reports/pr-<N>-*/index.html` shows a screenshot per step. Then `/issue-flow:regress all` runs green.
8. If Phase 7.5 was done: `/speckit-specify` a tiny two-story feature and check that it did **not** create a
   branch, and that `spec.md` has `AC-n` / `EDGE-n` IDs (the override is active). Then run `/speckit-plan`
   and `/issue-flow:spec-to-issues`. You should get an epic, two sub-issues with `Blocked by` where the spec
   says `Depends on`, and a `docs(spec):` PR into `DEV_BRANCH`. `/issue-flow:work-on-issue <EPIC>` must refuse
   and point to `/issue-flow:batch-work <EPIC>`.
9. Watch the dry-run for permission prompts. One case has not been confirmed in a live session yet: that
   Claude Code approves a multi-line `( cd … ; … )` subshell block without a prompt when every command
   inside it matches a rule (the BDD runs and the evidence publish use them). The docs say each subcommand
   is matched on its own, and `scripts/check-permissions.mjs` assumes that. If such a block prompts here,
   note which one, so the command can be split into separate calls.

---

## Keeping projects in sync (tell the user)

- The commands live in the marketplace repo. To change the flow: edit there, `git push`, then in each
  project run **`/plugin marketplace update issue-flow-marketplace`** (commands auto-version by commit
  SHA, so the latest commit is picked up). `/reload-plugins` applies it in the current session.
- `.claude/flow.config.md` is per-project and never touched by updates — no merge conflicts.
- If you add a new config key to a command, also add it to `templates/flow.config.example.md` and tell
  existing projects to add it to their `.claude/flow.config.md`.

### The contract that makes the flow work

- **Issue = source of truth.** No local plan files. Plan lives in the issue body; result in the `/report` comment.
- **`Closes #N` in a feature PR body** is mandatory: it is how push-to-prod knows what a release ships. It does **not** close the issue. GitHub honours closing keywords only in PRs into the default branch (`PROD_BRANCH`), so `/work-on-issue` closes the issue explicitly after the merge, and that moves the card to **Done**. A *release* PR lists its issues plainly instead; they are already closed.
- **Branch from `DEV_BRANCH`, PR into `DEV_BRANCH`, release `DEV_BRANCH → PROD_BRANCH`** as a **merge commit** (never squash the release).
- **Autonomous by default**; stop only at real forks (ambiguous AC, merge conflict, unfixable red CI, security finding, an existing-test edit no requirement of the issue explains). With `DECISION_JUDGE: on`, an ambiguous AC or an untestable requirement goes to an isolated decision judge first: it settles what is technical, records it on the issue, in the PR and in the report, and only product questions reach a human. Most of those questions should never reach the run at all: `/plan-issue` and `/spec-to-issues` run a readiness check before creating the issue, settle each open choice in the sign-off, and write the answers into the issue (a reworded AC, a mark, a `## Decisions` section the run treats as answered). Flags tune this: `/work-on-issue -ask` restores a human gate on every existing-test edit and `-bypass` removes it (except the deny-list, which `-bypass` never relaxes); `/batch-work -no-merge` runs an unattended night batch that opens PRs without merging, `-chain`/`-independent` override its dependence inference; `/plan-issue` without `-auto` runs a product review (UX + plan/AC sign-off) before creating the issue, and `-backlog` files it as `status:backlog` instead of the active queue.
- **Spec tests are written first, by someone else, and frozen.** `/plan-issue` writes numbered AC plus a verification spec (risks, edge cases, invariants, interface). `/work-on-issue` has an isolated sub-agent turn it into tagged tests before any code, forbids the implementer from touching them, sends mutation survivors back to that author, and checks by grep that every ID has a test. The matrix lands in the PR and the report.
- **Existing tests are gated, not frozen.** Tests guard against changes nobody asked for, not against the change the issue asks for. Editing or deleting one runs a deny-list (new skip/xfail, a scenario changed outside the author's commits, `TEST_PROTECTED_PATHS`, a frozen spec test) and then an isolated judge sub-agent that traces each change to the issue's requirements (AC, `## Decisions`, `## Changes scenarios`) using the test and source diffs. A change the issue requires is auto-accepted and recorded, with its trace, in the PR body and the `/report` comment. A change no requirement explains, such as a test edited in a module the issue does not reach, goes to a human.
- **Resumable, and the merge is GitHub's job.** Every command detects existing branch/PR/report state and re-enters where it left off, and with `AUTO_MERGE: true` the PR merges itself on green CI — so a session that dies or goes dormant during the wait costs one re-invocation, not a restart.
- **English for all agent-read artifacts**; user-facing chat in `USER_LANGUAGE`.
