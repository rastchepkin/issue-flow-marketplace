# issue-flow — a portable Claude Code plugin

The **issue-driven Claude Code workflow** from another repo, packaged as a **plugin marketplace** so
you can install it in any project and keep every project in sync with one command. The flow turns a
chat discussion into a GitHub issue, drives it to a merged PR via a TDD loop, reports the outcome on
the issue, and cuts releases — autonomously, with the **GitHub issue/PR as the single source of truth**.

## Why a plugin (and how sync works)

The commands are written **stack-agnostic**: every project-specific value (branch names, the
green-before-PR gate commands, e2e path, CI check name, deploy hooks) lives in a per-project file,
`.claude/flow.config.md`, which the commands **read at runtime**. The command bodies are therefore
identical across all projects and can be shared verbatim.

The plugin brings the process, never the stack: a command uses only the tools the config names and never
guesses one from the repo. Each key has three states — a value (used as written), `none` (a deliberate
opt-out, skipped quietly) and **absent** (not configured: the step does not run and the command says so
with a `⚠ <KEY> is not set …` line in chat, the PR body and the report). A few keys are required where they
are used (`DEV_BRANCH`; `TEST_CMD` and `CI_CHECK_NAME` for the commands that merge) and stop the command
when absent. Two capabilities are built on a specific tool, whatever the app's stack: BDD on playwright-bdd,
and `/issue-flow:verify-deploy` as the Dokploy adapter (another platform plugs in its own skill through
`DEPLOY_VERIFY_SKILL`).

That makes synchronization trivial:

```
edit a command  →  git push to the marketplace repo  →  in each project: /plugin marketplace update issue-flow-marketplace
```

Because `plugin.json` carries **no `version` field**, every commit is its own version — projects pick
up your latest commit on the next `/plugin marketplace update`. Your per-project `.claude/flow.config.md`
is never touched by updates, so there are no conflicts.

## The flow in one picture

```
discussion ──/issue-flow:plan-issue──▶ GitHub Issue ──/issue-flow:work-on-issue N──▶ branch → UX contract → spec tests → TDD → UX review → PR (Closes #N)
                    │                   AC-*, RISK-*,                         │
                    │                   EDGE-*, INV-*          spec tests by an ISOLATED author, frozen;
                    │                   (-backlog ⇒            mutation survivors → back to the author;
                    │                    status:backlog)       every spec ID traced to a test (grep)
             /issue-flow:ux-explore                                           │
             for UI-shaped work: ## UX contract                               │
                                                                              │
big feature (Spec Kit):                                                       │
  /speckit-specify → /speckit-clarify → /speckit-plan                         │
        └─/issue-flow:spec-to-issues──▶ epic + 1 sub-issue per user story ────┤
                                        specs/NNN-*/ merged as a docs PR      │
                                                                   decision judge: technical forks settled, product ones asked
                                                                   test-change judge (sub-agent)
                                                                   code + security review (2 sub-agents, parallel)
                                                                              │
                                                                  green CI → merge to DEV_BRANCH
                                                                  (GitHub's auto-merge, no agent needed)
                                                                              │
                                                          /issue-flow:report (auto) ──▶ one issue comment
                                                                              │
                                      many issues accumulate on DEV_BRANCH ───┘
                                                                              │
                                          /issue-flow:push-to-prod ──▶ DEV_BRANCH → PROD_BRANCH PR
                                                                              │
                                  manual prod steps from the issues' ## Prod checklist?
                                  ──▶ stop, user does them, confirms ──▶ continue
                                                                              │
                                                  merge-commit → live in PROD_BRANCH
```

**Board states.** The project board stays on GitHub's default three columns and needs no custom
automation — *Todo* and *Done* are built-in project workflows, and only *In Progress* is set by the
flow. The two states that are not columns:

| State | How it's represented | Why not a column |
|---|---|---|
| not scheduled | `status:backlog` label; the Todo view filters it out | orthogonal to the pipeline, and a column would fight the built-in "Item added → Todo" |
| cancelled | issue closed as **not planned** (`state_reason`) — never deleted, auto-archived off the board | GitHub already stores it natively; a column would duplicate it and accumulate forever |
| merged, not yet live | the open `DEV_BRANCH → PROD_BRANCH` release PR — it lists exactly those issues | that list maintains itself; a column needs a bespoke Action to stay in sync |

What holds the flow together:

- **The issue is the contract.** Everything — the plan, the AC, the test-change verdicts, the final
  report — lives on the issue and its PR, never in a local plan file.
- **Tests are written from the requirements, not from the code.** The agent that writes the code
  does not write the tests that define "done". An isolated author derives them from the issue's
  numbered AC, risks, edge cases and invariants before any code exists. They are frozen, hardened
  against surviving mutants by that same author, and traced ID by ID in the PR. Otherwise the tests
  pass because they were shaped to fit the code.
- **A UI is built to a contract, not guessed from the AC.** Acceptance criteria say what must work, not
  what the screen carries. Built from them alone, a screen gets a button for every backend capability and
  misses the controls that join the journey: cancel, back, the next action after a save, the empty state's
  call to action. So every UI issue carries a `## UX` contract (`/issue-flow:ux-explore`): per screen, the
  primary action, every control with the reason it exists (an AC, a flow step, a state), what is
  deliberately left off, and the states. `/plan-issue` and `/spec-to-issues` (as the feature's `ux.md`)
  settle it in the sign-off. When an issue lacks it, `/work-on-issue` drafts it unattended before the
  spec tests and records its assumptions. The implementer builds exactly that list, and an isolated
  reviewer checks the BDD step screenshots against it, fixing what breaks the contract or the journey
  and listing the rest for a person (`UX_CONTRACT`, `UX_REVIEW`).
- **Every command is resumable.** `/work-on-issue N` inspects branch, PR, and report state and
  re-enters at the right step, so a dead or dormant session costs one re-invocation, not a restart.
- **Decisions are made before the work, not during it.** `/plan-issue` and `/spec-to-issues` run a
  readiness check before creating an issue. It finds every choice the work run would otherwise stop
  for: an ambiguous AC, a requirement that cannot get a test, a migration, a CI edit, a version. Each
  one is settled in the sign-off and written into the issue: a reworded AC, a `manual`/`no-bdd` mark,
  or a `## Decisions` section. The work run reads that section as already answered. Requirements
  that collide word for word are read by their purpose (deleting a group may remove its last admin),
  never by granting a permission the spec does not give.
- **Nothing waits on a human that does not have to.** A test edit the issue's requirements call for
  is accepted by a sub-agent judge instead of a prompt; only an edit no requirement explains stops. So are open spec questions: a decision judge settles the technical ones (how a
  requirement is tested, internal design, versions) and records each decision for the user to read
  afterwards, so only questions that change what the client sees stop the run. The merge is handed to GitHub's auto-merge; and in `/batch-work`, an issue that
  does need a decision is parked as an open PR while the batch moves on. The batch itself never waits on CI:
  a small merge-driver sub-agent waits, merges and reports, while the next issue is already built on top of
  the open PR (`BATCH_STACK`) and moves onto `DEV_BRANCH` once it merges. Unrelated issues can run in
  parallel worktrees (`BATCH_PARALLEL`). With `TEST_AFFECTED_CMD`, the local runs test only what a change
  affects and the whole suite runs in CI.
- **A batch asks its questions at the start, not at 3 a.m.** Before any issue is worked, `/batch-work`'s
  spec phase (`BATCH_SPEC_PHASE`) writes the spec tests for every issue in the batch:
  - One author reads each group of related issues together. It finds requirements that collide across
    them and writes the shared test helpers once, through their own test-only PR.
  - One isolated author per issue then writes that issue's tests, in parallel, to a pushed `spec/<N>` branch.
  - Everything unclear goes to the decision judge, and what it cannot settle goes to the user in one
    message while the user is still there.

  When `/work-on-issue` reaches step 3.0, it cherry-picks those tests and checks again that they fail for
  the right reason. It runs the author again only for requirements that changed since.
- **You can see where the time went.** Every run writes a JSONL log to `.issue-flow/logs/` with per-step
  timings. With the trace hook installed (`.issue-flow/trace-hook.mjs`, registered in `.claude/settings.json`),
  Claude Code itself also logs every tool call and sub-agent, including calls inside sub-agents, with its
  duration. It masks secrets and never logs tool output. `node .issue-flow/trace-report.mjs <trace or session dir> --batch <run log>`
  turns this log into an agent tree and prints, for each agent:
  - the time split: tools, model, waiting on sub-agents, and idle;
  - the slowest calls;
  - the commands repeated on unchanged code;
  - token use (fresh input, cache writes, cache reads, output) with a cost weight at API list prices, by
    agent, role, model and issue, and the "cold" turns: a pause over five minutes lets the prompt cache
    expire, and the next turn writes the whole context again.

  Names, parents and tokens come from the session's transcripts in `~/.claude/projects/`, found from the
  trace (or `--transcripts <session dir>`). The batch wrap-up prints this command for you.

## Given/When/Then all the way down: the BDD regression

Every acceptance criterion is written `Given … when … then …`. With `BDD: on`, each one is also a
[playwright-bdd](https://vitalets.github.io/playwright-bdd/) scenario in a living regression, organized by
product area. The scenario is written by the isolated spec-test author before the code exists, and it is
frozen. The trail runs, with no gaps:

```
issue #12  AC-4: Given an empty album, when I upload 3 photos, then it shows them in upload order
   └─ features/albums/upload.feature   @area-albums  @spec-12-AC-4   Scenario: … (Given / When / Then)
        └─ HTML report: a screenshot under the Given, the When and the Then
             └─ bdd-trace.mjs: | #12 AC-4 | Uploading photos… | upload.feature:14 | ✅ passed |
                  ├─ PR / report comment (local run, this issue's areas)
                  └─ release PR ## Regression + report on the `regression-<sha7>` prerelease (full run; private repos)
```

When an issue changes behavior a scenario pins, it says so under `## Changes scenarios`. The author rewrites
that scenario, and the scenario keeps the tags of every issue that shaped it. Any other red scenario is a
regression. The full regression runs once per release, not per merge, and a red run blocks the release.
In `/batch-work` with `BDD_BATCH_SCOPE: deferred`, each PR runs only its own scenarios, and the areas the
batch touched run once on `DEV_BRANCH` after it. With `BDD_BATCH_SCOPE: batch`, PRs run no scenarios at
all, and that one run also covers every merged issue's own scenarios. Red scenarios go to the batch log
with the issues that touched their area.
`/regress` runs it on demand, and `/bdd-backfill <area>` brings existing features in. Setup:
[APPLY.md](APPLY.md) Phase 7.6. The templates are in `templates/bdd/`.

## Large features: Spec Kit for design, issue-flow for delivery

One issue is one PR, which is too small a unit for a feature with several user journeys or real design
work up front. For those, the flow plugs in [GitHub Spec Kit](https://github.com/github/spec-kit). Each tool
keeps the half it is good at:

| | Spec Kit | issue-flow |
|---|---|---|
| used for | `constitution`, `specify`, `clarify`, `plan` (+ `checklist`) | everything from the issue on |
| produces | `specs/NNN-*/`: spec with user stories, plan, data model, contracts | issues, frozen spec tests, PRs, reports, releases |
| not used | `tasks`, `implement`, `converge`, `analyze`, the `git` and `github` extensions | — |

`/issue-flow:spec-to-issues` is the bridge. It takes the feature directory, assigns IDs, drafts the risks
the spec lacks, and checks that every `FR-*` is covered by a story. It then creates an **epic plus one
sub-issue per user story**, ordered by priority and dependency, and merges the spec into `DEV_BRANCH` as a
docs PR. Stories map onto issues cleanly because Spec Kit already requires each one to be independently
testable and shippable. The IDs carry through unchanged: `AC-4` in the spec is `AC-4` in the issue and
`spec: #N/AC-4` in the test. The isolated test author gets the feature's `contracts/` and `data-model.md` as
the interface. The code review checks the constitution. `/batch-work <EPIC>` works the stories, and the epic
closes when the last one merges.

Why not `/speckit-implement`? There, the agent that writes the code also writes the tests, from a task list
where tests are optional. That is exactly the circularity this flow exists to prevent. Why not Spec Kit's
`git` extension? It cuts a branch per feature, and issue-flow cuts one per issue. The extension is off by
default, and it stays off. Setup: [APPLY.md](APPLY.md) Phase 7.5. The spec template override:
`templates/speckit/spec-template.md`.

## What's in the box

```
issue-flow-marketplace/                      ← repo root (the marketplace)
├── .claude-plugin/
│   └── marketplace.json                     ← marketplace manifest (lists the issue-flow plugin)
├── plugins/issue-flow/
│   ├── .claude-plugin/plugin.json           ← plugin manifest (no version → SHA-based auto-versioning)
│   └── commands/                            ← the slash commands, shared verbatim across projects
│       ├── plan-issue.md        ★ discussion → issue
│       ├── spec-to-issues.md    ○ Spec Kit feature (specs/NNN-*) → epic + one issue per user story
│       ├── regress.md           ○ run the BDD regression on demand (all / area / issue / tags)
│       ├── bdd-backfill.md      ○ pin an existing area's behavior as BDD scenarios, after sign-off
│       ├── work-on-issue.md     ★ issue → branch → TDD → PR → merge → report
│       ├── report.md            ★ one final comment on an issue
│       ├── push-to-prod.md      ★ cut a DEV→PROD release
│       ├── batch-work.md        ○ run work-on-issue over many issues
│       ├── ux-explore.md        ○ UX wireframing partner → the ## UX contract; -auto for unattended runs
│       ├── verify-deploy.md     ○ Dokploy adapter: is the merge live? (targets from flow.config)
│       └── mutation-test.md     ○ manual mutation testing with the project's tool (command + targets from flow.config)
├── templates/                               ← copied INTO each target project (NOT part of the plugin)
│   ├── flow.config.example.md               → becomes the project's .claude/flow.config.md (the only per-project coupling)
│   ├── CLAUDE.snippet.md                    → merge into the project's CLAUDE.md
│   ├── bdd/                                 → BDD_DIR: playwright.bdd.config.ts, bdd-trace.mjs, bdd-shots.mjs, features/{CONVENTIONS.md,steps/fixtures.ts}
│   ├── spec-trace.mjs                       → .issue-flow/spec-trace.mjs: the step-3.9 traceability gate
│   ├── trace-hook.mjs                       → .issue-flow/trace-hook.mjs: hook that logs every tool call and sub-agent
│   ├── trace-report.mjs                     → .issue-flow/trace-report.mjs: timeline, time split, slowest and repeated calls, tokens
│   ├── speckit/spec-template.md             → .specify/templates/overrides/ (only if the project uses Spec Kit)
│   ├── github/                              → copy into the project's .github/ (issue + PR templates, ci.example.yml)
│   ├── github.mcp.json                      → merge the github server into the project's .mcp.json
│   └── settings.example.json                → merge into the project's .claude/settings.json
├── docs/GITHUB-SETUP.md                     ← the GitHub side, by hand: branches, labels, CI, auto-merge, board
├── scripts/check-permissions.mjs            ← CI check: every command the flow runs is pre-approved, none is denied
├── scripts/check-permissions.test.mjs       ← regression tests for that checker (CI runs them too)
├── README.md                                ← you are here
└── APPLY.md                                 ← runbook: the same setup, written for the agent to execute
```

★ core · ○ optional helper

## How to use it

1. **Publish the marketplace once.** Put the contents of this folder in a new git repo (e.g.
   `github.com/<you>/issue-flow-marketplace`) and push.
2. **In each project**, tell the agent:
   > Install the issue-flow plugin from `<marketplace-repo-url>` and set it up here — follow
   > `APPLY.md` from the marketplace repo.

   The agent adds the marketplace, installs the plugin, writes `.claude/flow.config.md` for this
   project's stack, installs the GitHub infra, and verifies the wiring.
3. **To change the flow later**: edit a command in the marketplace repo, push, then run
   `/plugin marketplace update issue-flow-marketplace` in each project.
   That updates the commands only. The files `APPLY.md` copied into the project stay at their old
   version: the `templates/*.mjs` scripts, the GitHub templates, the `CLAUDE.md` snippet, the
   `flow.config.md` keys and the settings rules. To update those, ask the agent to bring what issue-flow
   installed up to date with the marketplace's `templates/` (per `APPLY.md`). It hands you the missing
   `.claude/settings.json` rules and hooks to paste in by hand, because it never edits that file itself.
   Then restart Claude Code, because hooks load only at startup.
   Run `node scripts/check-permissions.mjs` before pushing (CI runs it on every PR). It fails when a
   command calls a tool or shell command that `templates/settings.example.json` does not pre-approve, or
   one that a deny rule blocks. An unattended run would stall or fail on exactly those. It parses every
   shell block (```bash, sh, shell, zsh, console) as a whole, with quotes, heredocs and line continuations,
   and checks each simple command on its own, using Claude Code's rule semantics (`Bash(x:*)` needs a word
   boundary after `x`; `Bash(x*)` is a raw prefix). It also checks commands written inline in prose. It
   flags what prompts even with a matching rule: `$( … )` and backtick substitutions, calls to a shell
   function the block defines, redirects to a variable, `~`, absolute, glob or `../` path, `sed -i` /
   `sort -o`, and `cd` out of the project. Run a substitution's command as its own call and paste its
   output; write files inside the project with a literal path or a script's `--out`. It also checks that
   no block reads a shell variable that only an earlier block sets, since each Bash call starts a fresh
   shell. A `VAR=value cmd` prefix fails the allow check, because Claude Code does not strip it before
   matching. Put the variable on its own `export` line instead. PowerShell blocks fail (no PowerShell
   rules). Mark a line `<!-- permission: prompts -->` when a prompt there is intended.

See **[docs/GITHUB-SETUP.md](docs/GITHUB-SETUP.md)** if you want to do the GitHub side by hand
(branches, labels, CI, branch protection + auto-merge, the board), or `APPLY.md` for the same ground
written as a runbook the agent executes.

## Cost: per-command model tiering

Each command pins a `model:` in its frontmatter, so the flow runs cost-effectively regardless of your
session model — the strong (expensive) model is reserved for the work that actually benefits from it:

| Model | Commands | Why |
|---|---|---|
| **opus** | `plan-issue`, `spec-to-issues`, `ux-explore`, `bdd-backfill` | planning: the issue, its acceptance criteria and the design decide everything downstream, so this is where the strong model pays off |
| **sonnet** | `work-on-issue`, `batch-work`, `regress`, `push-to-prod`, `report`, `mutation-test` | implementation, procedural orchestration with guardrails; `batch-work` schedules issues around merges and parallel worktrees, too much state for haiku |
| **haiku** | `verify-deploy` | mechanical poll-and-compare |

**Everything on opus for one run.** `/work-on-issue <N> -opus` and `/batch-work <list> -opus` run the whole flow on opus:
the work driver and every sub-agent below (judges, authors, UX, reviews), whatever the `*_MODEL` keys say. `/batch-work`
forwards the flag to each task. The scheduling sub-agents (preflight, merge driver, deferred regression) stay on sonnet.
Without the flag, a `*_MODEL` key in `.claude/flow.config.md` is honored and a missing one means sonnet. Projects that
copied the old example have `opus` in those keys: change them to `sonnet` (or delete them) to get the new default.

**Effort.** Commands carry an `effort:` in the frontmatter: `high` for `plan-issue`, `spec-to-issues`, `ux-explore`; `medium` for
`work-on-issue`, `batch-work`; `low` for `report`. It covers the command's own thread. Sub-agents get theirs from the spawn:
`high` for the spec-test author, UX drafter and reviewer, code review and security review; `low` for the merge driver and the
deferred regression; the rest take the session default (medium for Sonnet 5.5 and Opus 5.5 in Claude Code). Needs Claude Code
2.1.292+ for the per-spawn parameter; `CLAUDE_CODE_EFFORT_LEVEL`, if set, overrides all of it.

Sub-agents get their model from the spawn, not the command frontmatter, so those are set explicitly (the opus entries below are the `-opus` / config-override values; the default is sonnet):

| Sub-agent | Spawned by | Model | Why |
|---|---|---|---|
| spec-test author | `work-on-issue` 3.0, 3.8, 3.9; `batch-work` Step A2 | opus (`SPEC_AUTHOR_MODEL`) | its tests define "done" and the implementer cannot change them |
| test foundation author | `batch-work` Step A2 (spec phase) | opus (`SPEC_AUTHOR_MODEL`) | reads related issues together: finds requirements that collide across them and writes the shared test helpers once |
| test-change judge | `work-on-issue` 3.6 | opus (`TEST_JUDGE_MODEL`) | it replaces a human approval gate — the one place not to cheap out |
| decision judge | `work-on-issue` ⚖ forks, `batch-work` Step A | opus (`DECISION_JUDGE_MODEL`) | it decides which open questions are product (they go to the user) and settles the technical ones; a wrong call ships behavior nobody agreed to |
| UX drafter | `work-on-issue` 2.5, `batch-work` Step A2 | opus (`UX_MODEL`) | runs `/ux-explore -auto` for a UI issue without a contract; its action list is what gets built |
| UX reviewer | `work-on-issue` 3.5c | opus (`UX_MODEL`) | checks the step screenshots against the contract and the journey; it did not build the screen |
| security review | `work-on-issue` 5.6 | opus | hard gate before merge; a miss ships a vulnerability |
| code review | `work-on-issue` 5.5 | opus | it must actually orchestrate the multi-agent review skill (~8–12 sub-agents); a lighter model tended to skip the fan-out and skim the diff itself |
| work driver | `batch-work` Step B | opus | runs the full `/work-on-issue` coding flow |
| preflight | `batch-work` Step A | sonnet | read-only: plan, `touches`/`refs` for the dependence graph, BDD areas, and a spec check that asks about untestable or ambiguous requirements before the run instead of stopping mid-task |
| deferred BDD regression | `batch-work` Step F | sonnet | runs `/regress` over the batch's areas on a clean `DEV_BRANCH` worktree and returns the failures as JSON |
| deploy verify | `work-on-issue` 8.5, `push-to-prod` 5.5 | haiku | mechanical poll-and-compare |

The two reviews are dispatched **in one message** so they run concurrently, and each returns only its
findings already reconciled against the issue — the raw review output never enters the flow's context.

To change a command's tier, edit its `model:` line (`opus` / `sonnet` / `haiku`), push, and
`/plugin marketplace update` in each project. To let a command follow your session model instead, delete
its `model:` line.
