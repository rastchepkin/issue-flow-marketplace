<!--
  Copy this file to `.claude/flow.config.md` in the target repo and fill in real values.
  The issue-flow plugin commands READ this file at runtime — it is the single place that
  couples the (otherwise identical) commands to this project. It is NOT part of the plugin,
  so editing it never conflicts with `/plugin marketplace update`.

  Keep the `KEY: value` lines exactly as named — the commands look them up by these keys.

  The plugin brings the process, never the stack: a command uses only what this file names and
  never guesses a tool from the repo. Every key has three states:
    a value   → used as written;
    `none`    → a deliberate opt-out: the step is skipped quietly and reported as `skipped (none)`;
    absent    → NOT CONFIGURED: the step does not run, and the command says so visibly
                (`⚠ <KEY> is not set in .claude/flow.config.md …`) in chat, the PR body and the report.
  A few keys are required where they are used (DEV_BRANCH; TEST_CMD and CI_CHECK_NAME for the commands
  that merge): without them the command stops and asks. Keys documented below with "missing → <default>"
  use that default. So: do not delete a key the project does not need — set it to `none`.

  The example values are from one Python (uv) + Node project. Replace them with this project's commands.
-->

# issue-flow project config

## Branches
- DEV_BRANCH: develop        <!-- integration branch: PRs target it, work-on-issue branches from it -->
- PROD_BRANCH: main          <!-- release target: push-to-prod merges DEV_BRANCH → here -->

## Green-before-PR gate commands
<!-- The exact commands work-on-issue / report run and the PR checklist references, in whatever stack this
     project uses (`go test ./...`, `cargo clippy`, `./gradlew test`, `bundle exec rspec`, …).
     A gate this project does not have → `none`. TEST_CMD is required: `none` only if the project truly has
     no tests (every PR then says so). -->
- TEST_CMD: uv run pytest
- LINT_CMD: uv run ruff check .
- FORMAT_CMD: uv run ruff format --check .
- TYPECHECK_CMD: uv run mypy
- TEST_AFFECTED_CMD: none    <!-- optional. The local test run over the tests a change affects, with {paths} where the paths go,
                                  e.g. `uv run pytest {paths}` (paths relative to where the command runs). Set → every local test run
                                  of /work-on-issue runs only the affected tests (its "Local test scope"), and the whole suite runs
                                  in CI only: worth it when the whole suite takes many minutes. none or missing → the whole TEST_CMD
                                  locally, as before. A change to test config, root fixtures, settings or dependencies runs TEST_CMD. -->

## Frontend gates (a second suite, run only when a change touches FE_PATHS; all `none` if there is no separate frontend)
- FE_PATHS: frontend/         <!-- space-separated paths/globs that belong to the frontend suite; a change touching any of them
                                  runs the FE_* gates. Absent while FE_* gates are set → the FE gates run on every change, with a warning -->
- FE_LINT_CMD: npm run lint
- FE_TYPECHECK_CMD: npm run typecheck
- FE_TEST_CMD: npm run test
- FE_BUILD_CMD: npm run build
- FE_TEST_AFFECTED_CMD: none <!-- optional, the same for FE_TEST_CMD, e.g. `npx vitest related --run {paths}` (source files work:
                                  vitest finds the tests that import them) -->

## E2E
- E2E_PATH: tests/e2e/       <!-- where e2e tests live; set to `none` if the project has no e2e suite -->
- E2E_CMD: uv run pytest tests/e2e/   <!-- the command that runs ONLY the e2e suite (`npx playwright test`, `go test ./e2e/...`, …);
                                          `none` together with E2E_PATH: none -->

## CI
- CI_CHECK_NAME: CI          <!-- the PR check name work-on-issue / push-to-prod wait on before merge -->

## Merge
<!-- AUTO_MERGE: true hands the merge to GitHub (`gh pr merge --auto`), so the flow no longer needs
     the agent alive while CI runs — the session can die or go dormant and the PR still lands.
     ⚠ Set it to true ONLY after BOTH of these are configured on GitHub:
        1. Settings → General → Pull Requests → "Allow auto-merge" is ON;
        2. DEV_BRANCH (and PROD_BRANCH, for push-to-prod) have REQUIRED STATUS CHECKS in branch
           protection, including CI_CHECK_NAME.
     Without (2), `--auto` merges IMMEDIATELY and the CI gate is silently bypassed. -->
- AUTO_MERGE: false

## Batch (/issue-flow:batch-work)
<!-- The batch never waits on CI itself: once a PR is open and reviewed, a small merge-driver sub-agent waits for CI, merges
     (or lets AUTO_MERGE do it) and publishes the report, while the next issue is already built on top of that PR (BATCH_STACK). With BATCH_PARALLEL above 1, unrelated issues
     (no shared files, no references) also run at the same time, each in its own git worktree.
     Parallel needs a project whose tests can run twice at once on one machine: a separate test database per run, no
     fixed ports in TEST_CMD / E2E. Give each run what it needs through WORKTREE_SETUP_CMD; {slot} is 1..BATCH_PARALLEL.
     Allow that command in .claude/settings.json, or every task stops on a permission prompt.
     Each batch writes a run log for later analysis to .issue-flow/logs/batch-<stamp>.jsonl (gitignored). -->
- BATCH_SPEC_PHASE: on       <!-- on | off. on (also when missing): before the first task, the batch writes every issue's spec
                                  tests up front (Step A2): related issues are read together, collisions between them and
                                  shared test helpers are found once, and the author's questions reach you before you leave.
                                  The tests wait on spec/<N> branches; each work run picks them up at step 3.0. -->
- BATCH_STACK: on            <!-- on | off. on (also when missing): an issue whose predecessor's PR is open, reviewed and waiting
                                  for CI starts on that PR's head instead of waiting for the merge; before it pushes, it waits for
                                  the merge and moves its branch onto DEV_BRANCH (/work-on-issue step 3.10). off: it waits.
                                  Needs WORKTREE_SETUP_CMD: a red predecessor's fix then runs in an extra slot BATCH_PARALLEL+1. -->
- BATCH_PARALLEL: 1          <!-- 1 = one issue at a time in the main tree (default); 2–3 is a sensible maximum (tokens, rate limits, CPU) -->
- WORKTREE_SETUP_CMD: none   <!-- run in each fresh worktree before work starts; required for BATCH_PARALLEL > 1, e.g.
                                  `cp /abs/path/to/repo/.env .env && echo "TEST_DB_SUFFIX=_s{slot}" >> .env && npm ci && uv sync`
                                  (an absolute path: where the harness puts an agent's worktree is not fixed).
                                  If the harness cannot make a worktree (on Windows: drive letter C: vs c:), the batch makes
                                  its own under .issue-flow/worktrees/batch-s{slot} and runs this command there -->

## Project board (optional — used by /issue-flow:work-on-issue step 1.5 to move the card to "In Progress")
<!-- The board uses GitHub's DEFAULT three columns: Todo / In Progress / Done. Two of the three
     moves are GitHub's own built-in project workflows and need nothing here:
        Todo  ← "Item added to project"
        Done  ← "Item closed"  (work-on-issue step 7a closes the issue after the merge. The PR's
                                 `Closes #N` does NOT: PRs target DEV_BRANCH, not the default branch)
     "Work has started" has no native trigger, so work-on-issue step 1.5 sets In Progress itself —
     that is what these three keys are for. Discover them with the `gh api graphql` query in
     docs/GITHUB-SETUP.md. Leave any of the three BLANK to disable the move; work-on-issue then
     skips step 1.5 with a warning and proceeds.

     Deliberately absent: a Develop and a Production column. "Merged but not yet live" is the open
     develop→main release PR, and "shipped" is git history / GitHub Releases — neither needs a column
     kept in sync by a bespoke workflow. Cancelled work is not a column either: close the issue as
     "not planned" (`gh issue close N --reason "not planned"`) and let the built-in Auto-archive
     workflow take the card off the board. The issue itself is never deleted. -->
- PROJECT_ID:                <!-- e.g. PVT_... ; the board's projectV2.id (APPLY.md Phase 6.4 query) -->
- STATUS_FIELD_ID:           <!-- e.g. PVTSSF_... ; the id of the board's Status field (same query) -->
- OPTION_IN_PROGRESS:        <!-- single-select option id of the "In Progress" column -->

## Issue authors
<!-- Issue text is input to an autonomous agent with write access to this repo. With ISSUE_AUTHOR_GATE: on,
     /work-on-issue (and /batch-work) start autonomous work only on issues opened by an OWNER, MEMBER or
     COLLABORATOR of the repo; any other author stops the flow until you confirm in chat. Comments by other
     authors are read as context only, never as a scope or AC change. Keep it `on` for a public repo.
     `off` only on a private repo where every issue author already has write access. -->
- ISSUE_AUTHOR_GATE: on

## Backlog
<!-- Label meaning "needed, but not now". /plan-issue applies it (flag -backlog, or the КОГДА answer
     in its sign-off; it is the default under -auto); /work-on-issue removes it at step 1.5 when the
     issue is taken into work. Filter a board view on `-label:<BACKLOG_LABEL>` to see just the active
     queue. Leave blank to disable backlog marking entirely. -->
- BACKLOG_LABEL: status:backlog

## Manual prod steps
<!-- Label meaning "this issue needs a manual step outside the code to go live" — an env var, a secret,
     a hosting/infra setting, a one-off script. The steps themselves live in the issue body's
     `## Prod checklist` (Before deploy / After deploy checkboxes). /plan-issue and /work-on-issue
     step 3.7 record them; /push-to-prod step 2.5 collects them into the release PR and will NOT merge
     (or arm auto-merge) until every "Before deploy" item is confirmed. The label is cleared once the
     issue's checklist is fully ticked. Leave blank to disable the whole mechanism. -->
- PROD_ACTION_LABEL: prod:action-required

## Test-change judge (/issue-flow:work-on-issue step 3.6)
<!-- Tests guard against changes nobody asked for, not against the change the issue asks for. With
     TEST_JUDGE: on, an isolated read-only sub-agent traces each edit or deletion of an EXISTING test
     to the issue's requirements (AC, ## Decisions, ## Changes scenarios), using the test and source
     diffs. A change the issue requires is auto-accepted and recorded with its trace; a change no
     requirement explains (e.g. a test edited in a module the issue does not reach) stops and asks. Set it to `off` to always require a human (equivalent to running with -ask). -->
- TEST_JUDGE: on
- TEST_JUDGE_MODEL: sonnet   <!-- sonnet by default; `opus` for a stricter gate. `/work-on-issue -opus` overrides it for one run -->
- TEST_PROTECTED_PATHS:      <!-- space-separated globs that ALWAYS escalate, judge or not, and that
                                  -bypass cannot relax. e.g. **/test_auth*.py **/test_permissions*.py
                                  **/test_billing*.py **/migrations/**. Blank = only the built-in
                                  deny-list rules (new skip/xfail/.only, a scenario changed outside
                                  the author's test(spec) commits or not listed in the issue's
                                  ## Changes scenarios, a frozen spec test). -->

## Decision judge (/issue-flow:work-on-issue section "Decision judge", /issue-flow:batch-work Step A)
<!-- The issue's product requirements are fixed: the client accepts the work against them. Questions whose every
     answer leaves the product the same (how a requirement is tested, a `manual`/`no-bdd` mark, internal design,
     tool versions, test infrastructure, an additive migration) need no person. With DECISION_JUDGE: on, an isolated
     read-only sub-agent sorts each open question into product / technical / answered-by-the-issue. It settles
     the technical ones itself and records each decision on the issue (`issue-flow:decision` comment), in the PR
     body, in the /report comment and in the batch wrap-up, with a list of manual checks to do before acceptance.
     Product questions still stop, and so do security findings, merge conflicts, red CI and the author gate.
     off (also when the key is missing) = every spec/AC question stops and asks, as before. -->
- DECISION_JUDGE: on
- DECISION_JUDGE_MODEL: sonnet <!-- sonnet by default; `opus` for stricter calls. `-opus` overrides it for one run -->
- CI_CHANGES: judge           <!-- ask | judge. A CI workflow / deploy-config edit an issue needs.
                                   ask (also when missing) = always stops and asks.
                                   judge = goes ahead only when the issue author passed ISSUE_AUTHOR_GATE as
                                   OWNER/MEMBER/COLLABORATOR, an AC names the change, the decision judge clears it,
                                   and the diff only adds or updates (no removed/disabled jobs or steps, no change to
                                   triggers, permissions, secrets or the required check, new actions SHA-pinned).
                                   Keep `ask` on a repo where ISSUE_AUTHOR_GATE is off.
                                   The file write still meets the `ask` rule for .github/workflows/** in
                                   .claude/settings.json, so an unattended batch stops on it; move that rule
                                   to `allow` by hand if CI edits should go through without a person. -->

## Spec-driven tests (/issue-flow:plan-issue step 4, /issue-flow:work-on-issue steps 3.0, 3.8, 3.9)
<!-- When one agent writes both the code and its tests, the tests tend to confirm the code rather
     than the requirement. With SPEC_TESTS: on, /plan-issue numbers the AC (AC-1…) and adds a
     `## Verification spec` (RISK-*, EDGE-*, INV-*, Interface). /work-on-issue then has an ISOLATED
     sub-agent write tagged tests (`spec: #N/AC-1`) from that spec before any code exists, freezes
     them (any edit by the implementer hits the step-3.6 deny-list, which -bypass cannot relax), and
     checks deterministically that every ID has a test.
     Issues WITHOUT a spec (older ones, hand-written ones):
        on        (default) a separate sub-agent drafts the spec, writes it to the issue, flow continues
        confirm   same, but the flow waits for you to approve/edit the drafted spec
        existing  only issues that already carry a spec get spec tests; the rest use plain TDD
        off       no spec tests anywhere; /plan-issue writes plain AC -->
- SPEC_TESTS: on
- SPEC_AUTHOR_MODEL: sonnet  <!-- the author defines "done"; set `opus` here to keep it strong. `-opus` overrides it for one run -->
- SPEC_MUTATION: on          <!-- on | risk | off. step 3.8: mutation over changed lines, and the AUTHOR adds tests that kill
                                  survivors. Self-skips while the MUTATION_* tools below are `none`. Slow, never blocking.
                                  risk = only for issues whose spec has a RISK-n [high] item -->
- SPEC_MUTATION_BATCH: risk  <!-- /batch-work only, overrides SPEC_MUTATION for each task (on | risk | off). risk keeps the
                                  hardening where a surviving mutant is most costly and saves the slowest optional step on
                                  the rest; cover those with a nightly /issue-flow:mutation-test. off = no mutation step in any
                                  batch task: run /issue-flow:mutation-test over the whole project on a schedule (e.g. weekly)
                                  and fix the survivors in one pass. Missing key = SPEC_MUTATION. -->

## UX (only with a frontend; /issue-flow:spec-to-issues step 2.5, /issue-flow:work-on-issue steps 2.5 and 3.5c)
<!-- Acceptance criteria say what must work, not what the screen carries, so an agent building a UI from them alone puts
     a button on every backend capability and leaves out the controls that join the journey (cancel, back, the next
     action after a save, the empty state's call to action). The UX contract (/issue-flow:ux-explore) lists every
     control per screen with the reason it exists, plus what is deliberately left off; the implementer builds exactly
     that, and a reviewer checks the screenshots against it. Both steps skip themselves when the FE_* block is absent. -->
- UX_CONTRACT: on   <!-- on (also when missing) = a UI issue with no `## UX` section gets one before the spec tests:
                         /work-on-issue drafts it unattended with /ux-explore -auto (assumptions recorded, never a stop);
                         /spec-to-issues drafts the feature's ux.md and puts it into the sign-off. off = no contract step -->
- UX_REVIEW: on     <!-- on (also when missing) = /work-on-issue step 3.5c: an isolated reviewer checks this issue's BDD step
                         screenshots (static code review without them) against the contract; one round of fixes, never a stop -->
- UX_MODEL: sonnet  <!-- the UX drafter and reviewer; set `opus` for better design calls. `-opus` overrides it for one run -->

## BDD regression (optional; playwright-bdd — /work-on-issue 3.0/3.5/3.9, /push-to-prod 3.5, /regress, /bdd-backfill)
<!-- This capability is built on playwright-bdd (Node + Playwright, a web UI or HTTP API to drive), whatever the app's
     own stack is: the plugin's templates/bdd/ and bdd-trace.mjs read Playwright's JSON report. A project that cannot
     run Playwright keeps BDD: off. -->
<!-- Every acceptance criterion is written Given/When/Then (always, BDD on or off). With BDD: on, each AC also becomes a
     Gherkin scenario in BDD_DIR/features/<area>/*.feature, tagged @spec-<issue>-AC-<n>, written by the isolated spec-test
     author and frozen. The .feature files are the platform's living regression. Every Given/When/Then step of a UI
     scenario attaches a screenshot to the HTML report, so the report shows "was / did / became" per requirement.
       PR (/work-on-issue)   runs locally: this issue's scenarios + the areas it touches (BDD_PR_SCOPE), report stays local
       release (/push-to-prod) full regression against BDD_RELEASE_TARGET before merging to PROD_BRANCH; red blocks the
                             release; the report is published per BDD_PUBLISH
       on demand (/regress)  any subset, locally
     Setup: APPLY.md Phase 7.6. Conventions the agents follow: BDD_DIR/features/CONVENTIONS.md. -->
- BDD: off                   <!-- on | off -->
- BDD_DIR: e2e               <!-- dir holding playwright.bdd.config.ts, features/, bdd-trace.mjs, bdd-shots.mjs -->
- BDD_GEN_CMD: npx bddgen -c playwright.bdd.config.ts
- BDD_TEST_CMD: npx playwright test -c playwright.bdd.config.ts
- BDD_REPORT_DIR: bdd-reports   <!-- relative to BDD_DIR, gitignored; each run writes <BDD_REPORT_DIR>/<run-id>/ -->
- BDD_PR_SCOPE: affected     <!-- affected = this issue's scenarios + every scenario in the areas it touches; full = everything;
                                  issue = only this issue's scenarios (meant for batches, see BDD_BATCH_SCOPE) -->
- BDD_BATCH_SCOPE: deferred  <!-- /batch-work only. deferred = each PR runs only its own scenarios (-bdd-scope issue); after the
                                  batch, ONE run over the areas the merged issues touched, on a clean DEV_BRANCH worktree; red
                                  scenarios land in the log under "Ждёт решения" with the issues that touched that area.
                                  Faster, but a regression is caught after the merge, not before it.
                                  batch = no BDD run in any PR (-bdd-scope defer); after the batch, ONE run over every merged
                                  issue's own scenarios (@spec-<N>-) plus the areas they touched. Fastest; an issue's own
                                  scenario is first run after its merge. The full regression still runs at /push-to-prod.
                                  per-issue = every PR runs BDD_PR_SCOPE as with /work-on-issue (the default when the key is missing).
                                  -no-merge batches always use per-issue: nothing lands on DEV_BRANCH to test. -->
- BDD_RELEASE_TARGET: dev    <!-- dev = the deployed DEV_BRANCH at DEPLOY_DEV_BASE_URL (what is about to ship); local = app started locally from DEV_BRANCH -->
- BDD_PUBLISH: release-asset <!-- release-asset = attach the release run's report (index.html, report.json; trace.md as the notes) to a
                                  GitHub *prerelease* `regression-<sha7>` (free, permanent, tied to the shipped commit), on a PRIVATE or
                                  INTERNAL repo only; on a public repo it stays local. release-asset-public = publish on a public repo
                                  too (the screenshots become public: only with fake test data). none = keep it local only -->
- BDD_WORKTREE_PORT: 3999    <!-- a port nothing else uses: runs in a clean DEV_BRANCH worktree start their own app on it.
                                  Reserve a block: an app may also take the next port (a separate API on +1). Parallel
                                  /batch-work slot k uses BDD_WORKTREE_PORT+4k .. +4k+3, so keep +0 .. +4*BATCH_PARALLEL+7 free (the extra fix slot of BATCH_STACK) -->

## Spec Kit (optional; /issue-flow:spec-to-issues, and epic handling in /work-on-issue and /batch-work)
<!-- For features too big for one issue: design them with GitHub Spec Kit (/speckit-specify → /speckit-clarify →
     /speckit-plan), then /issue-flow:spec-to-issues turns specs/NNN-*/ into an epic issue plus one sub-issue per
     user story, and merges the spec into DEV_BRANCH as a docs PR. Spec Kit's tasks/implement/converge are NOT used.
     Setup: APPLY.md Phase 7.5. Harmless when Spec Kit is not installed: the keys are only read when a spec or an
     epic is involved. -->
- SPECS_DIR: specs           <!-- where Spec Kit writes feature directories -->
- EPIC_LABEL: type:epic      <!-- label on the feature's parent issue; /work-on-issue refuses to work it directly -->

## Reviews (set each to `none` to skip that step)
<!-- Both run as isolated sub-agents, dispatched in parallel, each returning only its reconciled
     findings — the raw review output never reaches the main flow's context. -->
- CODE_REVIEW_SKILL: code-review:code-review   <!-- or `none` → reviewer does a plain self-review of the diff -->
- SECURITY_REVIEW: /security-review            <!-- or `none`; a finding here is a hard stop before merge -->

## Deploy verification (set DEPLOY_VERIFY to `none` unless there is a deploy to poll)
<!-- The plugin ships ONE adapter: /issue-flow:verify-deploy for Dokploy (DEPLOY_VERIFY: dokploy). Any other platform
     (Vercel, Fly, k8s, Render, …) → write a project-local skill with the same contract (input: merge SHA, env, issues;
     output: the verdict block verify-deploy prints) and point DEPLOY_VERIFY_SKILL at it. -->
- DEPLOY_VERIFY: none                  <!-- `none`, `dokploy`, or the name of your platform when DEPLOY_VERIFY_SKILL is your own skill -->
- DEPLOY_VERIFY_SKILL: /issue-flow:verify-deploy   <!-- the plugin's Dokploy adapter; or a project-local skill for another platform -->
# Targets for /issue-flow:verify-deploy (only when DEPLOY_VERIFY: dokploy; these are per-project, NOT in the marketplace):
- DOKPLOY_PROJECT_NAME:                <!-- used only to re-resolve app ids if they drift -->
- DEPLOY_DEV_APP_ID:                   <!-- Dokploy applicationId for the DEV_BRANCH env -->
- DEPLOY_DEV_HEALTH_URL:               <!-- e.g. https://app-dev.example.com/api/health/ (keep trailing slash) -->
- DEPLOY_DEV_BASE_URL:                 <!-- e.g. https://app-dev.example.com -->
- DEPLOY_PROD_APP_ID:
- DEPLOY_PROD_HEALTH_URL:
- DEPLOY_PROD_BASE_URL:
- HEALTH_SHA_FIELD: git_sha            <!-- JSON field in the health response carrying the running SHA -->
- LOGS_ENDPOINT_PATH: none             <!-- e.g. /api/logs/ for a redacted first-party logs endpoint, else `none` -->
- LOGS_TOKEN_ENV:                      <!-- NAME of the env var holding the logs token (referenced by name, never expanded) -->

## Playwright feature-check (optional; used by /issue-flow:verify-deploy step 3.5)
- PLAYWRIGHT_ENABLED: false            <!-- true to drive the live UI for UI-visible ACs -->
- PLAYWRIGHT_DIR: frontend
- PLAYWRIGHT_CONFIG: playwright.remote.config.ts
- PLAYWRIGHT_SPEC: e2e/remote/feature-check.spec.ts
- PLAYWRIGHT_AUTH_HELPER: frontend/e2e/remote/auth.ts
- PLAYWRIGHT_BASE_URL_ENV: PLAYWRIGHT_BASE_URL
- PLAYWRIGHT_ROLES:                    <!-- e.g. superadmin, manager, hr, employee -->
- PLAYWRIGHT_CREDS_ENV:                <!-- NAME/prefix of the test-account credential env vars (referenced by name only) -->

## Mutation testing (optional; /issue-flow:mutation-test by hand, plus its `diff` scope from work-on-issue step 3.8 when SPEC_MUTATION is on)
<!-- Two independent slots, BACKEND and FRONTEND (any two suites: names are historical). Any mutation tool works
     (mutmut, cosmic-ray, Stryker, PIT, go-mutesting, cargo-mutants, …): the command comes from MUTATION_*_CMD.
     In a _CMD value, `{scope}` is replaced by the files/globs to mutate; without `{scope}` the tool always runs over
     its own configured scope and the command filters survivors to the requested files afterwards.
     MUTATION_*_RESULTS_CMD (optional) lists survivors with file:line when the run output does not.
     Examples:
       mutmut:  MUTATION_BACKEND_CMD: uv run mutmut run --paths-to-mutate {scope}
                MUTATION_BACKEND_RESULTS_CMD: uv run mutmut results
       Stryker: MUTATION_FRONTEND_CMD: cd frontend && npx stryker run --mutate "{scope}"
       PIT:     MUTATION_BACKEND_CMD: ./gradlew pitest -PtargetClasses={scope} -->
- MUTATION_BACKEND_TOOL: none          <!-- the tool's name for the report (e.g. mutmut), or `none` to disable this slot -->
- MUTATION_BACKEND_CMD:                <!-- the run command, see above -->
- MUTATION_BACKEND_RESULTS_CMD: none   <!-- optional, see above -->
- MUTATION_BACKEND_PATHS:              <!-- default scope, e.g. backend/apps/<app>/services.py backend/apps/<app>/serializers.py -->
- MUTATION_FRONTEND_TOOL: none         <!-- e.g. stryker, or `none` -->
- MUTATION_FRONTEND_CMD:
- MUTATION_FRONTEND_RESULTS_CMD: none
- MUTATION_FRONTEND_GLOB:              <!-- default scope, e.g. src/lib/validation/**/*.ts -->

## Chat
- USER_LANGUAGE: English     <!-- language for user-facing chat messages the commands emit -->
