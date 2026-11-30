// issue-flow BDD fixtures: every step definition file imports Given/When/Then from here.
//
// The AfterStep hook is what turns a run into evidence. After every Given/When/Then step of a UI scenario, a
// full-page screenshot is attached to THAT step, so the HTML report reads "this was the state (Given), this
// was done (When), this is the result (Then)". API scenarios (tagged @api) have no page; their steps attach
// the request and the response instead, via attachExchange().
//
// Needs playwright-bdd >= 9.1. In 9.0.x AfterStep runs only after a step that passed, so a failed step
// gets no screenshot. 9.1 runs it after a failed step too and sets `$step.error` (checked in 9.1.0 and 9.2.1).
// `$testInfo.attach` inside AfterStep: playwright-bdd maps the
// attachment to the step that just ran, so the Cucumber HTML report shows it under that Given/When/Then.
// On 10.x, `$step.attach(...)` is the newer equivalent.
import { test as base, createBdd } from 'playwright-bdd';
import type { APIResponse, TestInfo } from '@playwright/test';

export const test = base.extend<{}>({
  // Project-wide fixtures go here (logged-in page per role, seeded data, …).
});

export const { Given, When, Then, Before, After, BeforeStep, AfterStep } = createBdd(test);

AfterStep({ tags: 'not @api' }, async ({ page, $testInfo, $step }) => {
  // Also on a failed step: the screenshot of the failure is the most useful one.
  await $testInfo.attach($step.error ? `FAILED — ${$step.title}` : $step.title, {
    contentType: 'image/png',
    body: await page.screenshot({ fullPage: true }),
  });
});

/**
 * Evidence for API steps: attach what was sent and what came back to the current step.
 * Usage in a step: `When('I create album {string}', async ({ request, $testInfo }, name) => { … attachExchange($testInfo, {...}, res) })`
 */
export async function attachExchange(
  testInfo: TestInfo,
  request: { method: string; url: string; body?: unknown },
  response: APIResponse,
): Promise<void> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = await response.text();
  }
  await testInfo.attach('request', { contentType: 'application/json', body: JSON.stringify(request, null, 2) });
  await testInfo.attach(`response ${response.status()}`, {
    contentType: 'application/json',
    body: JSON.stringify({ status: response.status(), body }, null, 2),
  });
}
