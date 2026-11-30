# BDD regression — conventions

This directory is the platform's **living regression**: one Gherkin scenario per acceptance criterion
of every issue that shipped through issue-flow, plus backfilled scenarios that pin the behavior of
older features. It is run with [playwright-bdd](https://vitalets.github.io/playwright-bdd/), and every
Given/When/Then step of a UI scenario leaves a screenshot in the HTML report. That report is the
evidence that a requirement holds.

Every agent that writes scenarios (the `/work-on-issue` spec-test author, `/bdd-backfill`) follows this
file. Humans too.

## Layout

```
features/
├── <area>/                      one directory per product area (albums, billing, auth, …)
│   └── <capability>.feature     one file per capability; scenarios from many issues live together
└── steps/
    ├── fixtures.ts              Given/When/Then + the per-step screenshot hook. Import from here.
    └── <area>.steps.ts          step definitions, shared across features
```

Files are organized by **what the platform does**, never by issue. An issue adds scenarios to the
capability's file, or changes them there. It does not get a file of its own.

## Tags

| Tag | Where | Meaning |
|---|---|---|
| `@area-<area>` | the `Feature:` line, once per file | the product area. `/regress albums` and the PR-scope runs select by it |
| `@spec-<N>-AC-<k>` | a scenario | it verifies acceptance criterion AC-k of issue #N. Exactly the IDs on the issue |
| `@spec-<N>-<RISK\|EDGE\|INV>-<k>` | a scenario | only when that item is a user-visible flow. Most of them are unit tests |
| `@backfill` | a scenario | pins behavior that existed before the regression did (`/bdd-backfill`) |
| `@api` | a scenario | no browser: drives the HTTP API with `request` and attaches request/response, not screenshots |

**Tags accumulate.** When issue #30 changes a scenario first written for #12, the scenario keeps
`@spec-12-AC-4` and gains `@spec-30-AC-1`. The tags are the scenario's history: every requirement it has
answered for. A `@backfill` scenario that an issue changes keeps `@backfill` as well.

## Writing a scenario from an acceptance criterion

The AC on the issue is already Given/When/Then. The scenario says the same thing, in the same words:

```gherkin
@area-albums
Feature: Uploading photos

  @spec-12-AC-4
  Scenario: Uploading photos to an empty album shows them in upload order
    Given I am signed in as "owner"
    And I have an empty album "Trip"
    When I upload "a.jpg", "b.jpg" and "c.jpg" to "Trip"
    Then the album "Trip" shows 3 photos in the order "a.jpg", "b.jpg", "c.jpg"
```

- **One scenario per AC.** The scenario title is the AC in one line.
- **Given** sets up state through the product (the UI, the API, or a project fixture that seeds
  data), never through private internals. **When** is the one user action the AC is about. **Then**
  asserts the outcome the AC names, with exact values.
- **Steps describe behavior, not clicks.** Write `When I upload "a.jpg" to "Trip"`, not
  `When I click "#upload-btn"`. The step definition holds the clicks.
- **Locators.** Use role, label or visible text from the AC first (`getByRole('button', { name: 'Upload' })`).
  Where nothing user-visible identifies an element, use `data-testid`. The spec author names every new
  testid it relies on, and the implementer must add exactly those.
- **Reuse steps** from `features/steps/` before writing new ones. One phrasing per action across the
  whole platform.
- **No waits by time.** Use Playwright's auto-waiting assertions (`await expect(locator).toHaveText(...)`).
- **Independent.** Each scenario sets up its own data and passes in any order, alone or in parallel.
- **Language:** English, like every artifact the agents read.

## Changing behavior

When an issue changes behavior that a scenario pins, the issue lists that scenario under
`## Changes scenarios`. The **spec-test author** rewrites it to the new behavior and adds the issue's tag.
The implementer never edits a `.feature` file or a step definition. A scenario that goes red, and that
the issue did not declare as changing, is a regression: fix the code, not the scenario.

A scenario is deleted only when the behavior is removed on purpose and the issue says so. The deletion
goes through the existing-test gate like any other.

## Running

```bash
npx bddgen -c playwright.bdd.config.ts && npx playwright test -c playwright.bdd.config.ts --grep "@area-albums"
```

`BDD_BASE_URL` points the run at a deployed environment. Without it, the config starts the app locally.
`BDD_REPORT_DIR` chooses where the report goes. `node bdd-trace.mjs <report.json>` prints the
requirement → scenario → result table. Reports stay local in `bdd-reports/` (gitignored). Only the
pre-release full run, from `/push-to-prod`, is published, as release assets on a GitHub prerelease (private repos only, unless the config opts in).
