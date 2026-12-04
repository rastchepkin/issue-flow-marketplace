## What & why
Closes #

## Test changes
<!-- One of:
     - Only new tests added; existing tests not touched.
     - Existing tests modified/deleted — one line each:
       `path/to/test::name` — deleted/rewritten/skipped. Judge: accept|escalate (trace: the AC ID / Decisions line / Changes scenarios or Affected existing tests entry it follows from, or none; lost: what is no longer checked, or none). Accepted: automatically / confirmed by user / `-bypass`. Reason: … -->

## Decisions made without a stop
<!-- Only if the isolated decision judge settled technical questions (the issue's `issue-flow:decision`
     comments). One line each: `<ID> (step <step>) — <question> → <decision>. <why>`, then
     "Manual checks before acceptance: …". The product requirements were not changed. Delete otherwise. -->

## Not configured
<!-- Only if a gate of .claude/flow.config.md is missing or `none`: one ⚠ line per gate that did not run
     (e.g. `⚠ no test gate (TEST_CMD: none)`). Delete otherwise. -->

## Traceability
<!-- Only if the issue has a verification spec (AC-*/RISK-*/EDGE-*/INV-* IDs). One row per ID:
     | ID | Requirement / risk | Tests | Status |   — every non-manual ID needs ≥1 green test tagged
     `spec: #N/<ID>`. Add the mutation score on changed lines and any spec gaps. Delete otherwise. -->

## BDD evidence
<!-- Only if BDD is on in .claude/flow.config.md. The local run: scope, run id, result, and the
     requirement → scenario → result table from bdd-trace.mjs for this issue. Scenarios changed via the
     issue's `## Changes scenarios` are listed with what changed. Delete otherwise. -->

## Prod steps
<!-- Only if this change needs a manual step outside the code to go live (env var, secret, infra
     setting, one-off script). Track the steps in the issue's `## Prod checklist` and label it
     `prod:action-required` — /push-to-prod will not deploy until the "Before deploy" items are done.
     Delete this section otherwise. Never paste secret values. -->

## Checklist
- [ ] TDD: red → green → refactor completed
- [ ] Spec tests by an isolated author, untouched by the implementer, every ID traced OR no spec on this issue
- [ ] Every gate command in `.claude/flow.config.md` green (TEST_CMD incl. E2E_PATH, LINT_CMD, FORMAT_CMD, TYPECHECK_CMD, FE_*)
- [ ] E2E test added/updated OR noted "E2E not applicable: <reason>"
- [ ] BDD: every AC has a green scenario tagged `@spec-<N>-AC-<k>` (local run attached above) OR BDD off / AC marked `no-bdd`
- [ ] Existing-test changes judged and recorded above OR existing tests not touched
- [ ] docs/README updated if needed
