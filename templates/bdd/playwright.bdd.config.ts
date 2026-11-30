// issue-flow BDD regression config (playwright-bdd).
// Copy into BDD_DIR (see .claude/flow.config.md). The issue-flow commands drive it through env vars:
//   BDD_BASE_URL    app under test; unset → the webServer below starts the app locally
//   BDD_REPORT_DIR  where this run's report goes (bdd-reports/<run-id>); unset → bdd-reports/latest
//   BDD_PORT        port of the locally started app; unset → 3000
//   BDD_FRESH_SERVER  set (=1) → never reuse a server already on BDD_PORT; start this checkout's app or fail.
//                   The flow sets it, with a spare BDD_PORT, for runs in a clean worktree of DEV_BRANCH:
//                   reusing whatever already listens there (often the feature branch's dev server) would
//                   test the wrong code.
// and select scenarios with `--grep` on Gherkin tags (@spec-<issue>-AC-<n>, @area-<name>, @backfill).
import { defineConfig, devices } from '@playwright/test';
import { defineBddConfig, cucumberReporter } from 'playwright-bdd';

const reportDir = process.env.BDD_REPORT_DIR ?? 'bdd-reports/latest';
const port = process.env.BDD_PORT ?? '3000'; // ← this project's default local port
const baseURL = process.env.BDD_BASE_URL ?? `http://localhost:${port}`;

const testDir = defineBddConfig({
  features: 'features/**/*.feature',
  steps: 'features/steps/**/*.ts',
});

export default defineConfig({
  testDir,
  fullyParallel: true,
  retries: 0, // a flaky scenario is a finding, not something to retry away
  reporter: [
    // One HTML file with every step's screenshot embedded under its Given/When/Then: the evidence.
    cucumberReporter('html', { outputFile: `${reportDir}/index.html`, skipAttachments: ['video/webm'] }),
    // Machine-readable results for bdd-trace.mjs (requirement → scenario → result).
    cucumberReporter('json', { outputFile: `${reportDir}/report.json` }),
    ['list'],
  ],
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  // Local runs start the app themselves. Remote runs (BDD_BASE_URL set, e.g. the deployed dev env) do not.
  webServer: process.env.BDD_BASE_URL
    ? undefined
    : {
        command: 'npm run dev', // ← this project's start command (or `docker compose up`); it must honor PORT
        url: baseURL,
        env: { PORT: port },
        // Reusing a running dev server is a convenience for local runs. It is off when BDD_FRESH_SERVER is set,
        // and on CI: there, an already-occupied port means something is wrong.
        reuseExistingServer: !process.env.CI && !process.env.BDD_FRESH_SERVER,
        timeout: 180_000,
      },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
