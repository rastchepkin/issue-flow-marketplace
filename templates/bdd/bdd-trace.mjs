#!/usr/bin/env node
// issue-flow BDD traceability: requirement → scenario → result, from a Cucumber JSON report.
//
//   node bdd-trace.mjs <report.json> [--title "<text>"] [--issue <N>] [--evidence "<where the HTML report is>"] [--out <trace.md>]
//
// Prints Markdown to stdout, and with --out also writes it to that file. Use --out, not a shell redirect:
// `> $BDD_REPORT_DIR/trace.md` targets a shell variable, which makes Claude Code prompt. Exit code: 0 when every scenario passed, 1 when any failed or was not run,
// 1 also when NO scenario is in scope (an empty report is a broken run, never a green one) and when none
// of them passed (all skipped proves nothing), 2 on bad input.
// Requirement tags look like @spec-<issue>-<ID>, where ID is AC-n / RISK-n / EDGE-n / INV-n
// (e.g. @spec-12-AC-4). A scenario can carry several: every issue that defined or changed it.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!file) {
  console.error('usage: node bdd-trace.mjs <report.json> [--title t] [--issue N] [--evidence text] [--out file]');
  process.exit(2);
}

let features;
try {
  features = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`cannot read ${file}: ${e.message}`);
  process.exit(2);
}

const SPEC = /^@spec-(\d+)-((?:AC|RISK|EDGE|INV)-\d+)$/;
// Hook steps (Before/After) are marked hidden by the cucumber JSON reporter. Everything else is a Gherkin step,
// in whatever language the feature is written (Дано/Когда/Тогда count the same as Given/When/Then).
const isHook = (s) => s.hidden === true || /^(before|after)$/i.test(String(s.keyword ?? '').trim());
const onlyIssue = opt('--issue')?.replace(/^#/, ''); // accept both 12 and #12

const scenarios = [];
for (const f of features) {
  const featureTags = (f.tags ?? []).map((t) => t.name);
  for (const el of f.elements ?? []) {
    if (el.type === 'background') continue;
    const tags = [...new Set([...featureTags, ...(el.tags ?? []).map((t) => t.name)])];
    const steps = (el.steps ?? []).filter((s) => !isHook(s));
    const all = el.steps ?? [];
    const failed = all.some((s) => s.result?.status === 'failed');
    const notRun = all.some((s) => ['undefined', 'pending', 'ambiguous'].includes(s.result?.status));
    const status = failed ? 'failed' : notRun ? 'not run' : steps.length > 0 && steps.every((s) => s.result?.status === 'passed') ? 'passed' : 'skipped';
    scenarios.push({
      name: el.name,
      where: `${f.uri}:${el.line}`,
      tags,
      reqs: tags.map((t) => t.match(SPEC)).filter(Boolean).map((m) => ({ issue: Number(m[1]), id: m[2] })),
      area: tags.find((t) => t.startsWith('@area-'))?.slice(6) ?? '—',
      backfill: tags.includes('@backfill'),
      status,
      steps: steps.length,
    });
  }
}

const icon = { passed: '✅ passed', failed: '❌ failed', skipped: '⏭ skipped', 'not run': '⚠ not run' };
const esc = (s) => String(s).replace(/\|/g, '\\|');
const out = [];
out.push(`# ${opt('--title') ?? 'BDD traceability'}`, '');
if (opt('--evidence')) out.push(`Evidence (HTML report with a screenshot per Given/When/Then step): ${opt('--evidence')}`, '');

const rows = [];
for (const s of scenarios) for (const r of s.reqs) if (!onlyIssue || String(r.issue) === onlyIssue) rows.push({ ...r, s });
rows.sort((a, b) => a.issue - b.issue || a.id.localeCompare(b.id, 'en', { numeric: true }));

out.push('## Requirement → scenario → result', '');
if (rows.length === 0) out.push('_No scenario carries a requirement tag in this run._', '');
else {
  out.push('| Requirement | Scenario | Feature | Steps | Result |', '|---|---|---|---|---|');
  for (const r of rows) out.push(`| #${r.issue} ${r.id} | ${esc(r.s.name)} | \`${r.s.where}\` | ${r.s.steps} | ${icon[r.s.status]} |`);
  out.push('');
}

if (!onlyIssue) {
  const untagged = scenarios.filter((s) => s.reqs.length === 0);
  if (untagged.length) {
    out.push('## Scenarios without a requirement tag', '');
    out.push('| Scenario | Area | Origin | Feature | Result |', '|---|---|---|---|---|');
    for (const s of untagged) out.push(`| ${esc(s.name)} | ${s.area} | ${s.backfill ? 'backfill (pinned existing behavior)' : 'untraced'} | \`${s.where}\` | ${icon[s.status]} |`);
    out.push('');
  }
  const byArea = new Map();
  for (const s of scenarios) {
    const a = byArea.get(s.area) ?? { total: 0, passed: 0 };
    a.total += 1;
    if (s.status === 'passed') a.passed += 1;
    byArea.set(s.area, a);
  }
  out.push('## By area', '', '| Area | Passed / total |', '|---|---|');
  for (const [a, v] of [...byArea].sort()) out.push(`| ${a} | ${v.passed} / ${v.total} |`);
  out.push('');
}

const scope = onlyIssue ? scenarios.filter((s) => s.reqs.some((r) => String(r.issue) === onlyIssue)) : scenarios;
const count = (st) => scope.filter((s) => s.status === st).length;
if (scope.length === 0) {
  out.push('**No scenarios in scope.** The report is empty or nothing matched: the run did not happen, it is not green.', '');
} else if (count('passed') === 0) {
  out.push('**No scenario passed.** Everything in scope was skipped: nothing was verified, it is not green.', '');
}
out.push(`**Summary:** ${scope.length} scenarios — ${count('passed')} passed, ${count('failed')} failed, ${count('not run')} not run, ${count('skipped')} skipped.`);
const md = out.join('\n');
console.log(md);
if (opt('--out')) {
  try {
    mkdirSync(dirname(opt('--out')), { recursive: true });
    writeFileSync(opt('--out'), md + '\n');
  } catch (e) {
    console.error(`cannot write ${opt('--out')}: ${e.message}`);
    process.exit(2);
  }
}
process.exit(count('passed') === 0 || count('failed') + count('not run') > 0 ? 1 : 0);
