#!/usr/bin/env node
// issue-flow traceability gate (/work-on-issue step 3.9): which requirement IDs of an issue have a test.
// Plain text matching, no judgment. Installed as .issue-flow/spec-trace.mjs in the project (APPLY.md Phase 5).
//
//   node .issue-flow/spec-trace.mjs <N> <issue-body-file> [--bdd-dir <BDD_DIR>]
//
// <issue-body-file> holds the issue body, written with the Write tool to .issue-flow/scratch/issue-<N>.md
// (gitignored). The script prints, one list per line:
//   declared:              IDs the issue declares, minus the (manual: …) ones
//   tagged:                IDs a test claims with `spec: #<N>/<ID>`
//   scenarios:             IDs a .feature file under <BDD_DIR>/features tags with @spec-<N>-<ID>   (--bdd-dir only)
//   uncovered:             declared, but no test and no scenario
//   orphans:               a tag for an ID the issue does not declare
//   acs-without-scenario:  ACs (minus manual / no-bdd) with no scenario                            (--bdd-dir only)
// Exit code: 0 when uncovered, orphans and acs-without-scenario are all empty, 1 otherwise, 2 on bad input.
//
// Only DEFINITION lines declare an ID: a list item that starts with it ("- [ ] AC-1: …", "- RISK-1 [high]: …",
// "- **EDGE-2** (US1): …"). An ID merely mentioned elsewhere ("race like EDGE-2") declares nothing.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// The test files that count. Keep in sync with the TESTS array of /work-on-issue step 3.6, and adapt both
// to this project's test layout. Keep the :(top,glob) prefix: without glob, git's **/ needs a leading
// directory; top anchors the pattern at the repository root whatever the working directory.
const TESTS = [
  ':(top,glob)**/test_*.py',
  ':(top,glob)**/*_test.go',
  ':(top,glob)**/*.test.*',
  ':(top,glob)**/*.spec.*',
  ':(top,glob)**/tests/**',
  ':(top,glob)**/__tests__/**',
  ':(top,glob)**/conftest.py',
];

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const [n, issueFile] = positional;
if (!/^\d+$/.test(n ?? '') || !issueFile) {
  console.error('usage: node spec-trace.mjs <N> <issue-body-file> [--bdd-dir <BDD_DIR>]');
  process.exit(2);
}
let body;
try {
  body = readFileSync(issueFile, 'utf8');
} catch (e) {
  console.error(`cannot read ${issueFile}: ${e.message}`);
  process.exit(2);
}
const bddDir = opt('--bdd-dir');

const ID = '(?:AC|RISK|EDGE|INV)-[0-9]+';
const DEF = new RegExp(`^[ \\t]*- (?:\\[[ xX]\\] )?\\**(${ID})`);
const byId = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const uniq = (xs) => [...new Set(xs)].sort(byId);

// git grep -h -o -E; exit 1 means "no match", anything else is an error.
function gitGrep(pattern, pathspecs) {
  try {
    return execFileSync('git', ['grep', '-h', '-o', '-E', pattern, '--', ...pathspecs], { encoding: 'utf8', maxBuffer: 64 << 20 })
      .split(/\r?\n/).filter(Boolean);
  } catch (e) {
    if (e.status === 1) return [];
    console.error(`git grep failed: ${e.message}`);
    process.exit(2);
  }
}

// Sections that only refer to IDs never declare one, even on a line that starts with an ID: `## Decisions`
// (answers settled at planning), `## Changes scenarios` and `## Affected existing tests`.
const REFERENCE_ONLY = /^##[ \t]+(Decisions|Changes scenarios|Affected existing tests)\b/i;
let inReferenceSection = false;
const defs = body
  .split(/\r?\n/)
  .filter((l) => {
    if (/^##[ \t]/.test(l)) inReferenceSection = REFERENCE_ONLY.test(l);
    return !inReferenceSection;
  })
  .map((l) => [l, DEF.exec(l)?.[1]])
  .filter(([, id]) => id);
const declared = uniq(defs.filter(([l]) => !l.includes('(manual:')).map(([, id]) => id));
const acs = uniq(defs.filter(([l]) => !/\((manual|no-bdd):/.test(l)).map(([, id]) => id).filter((id) => id.startsWith('AC-')));

const tagRe = new RegExp(`#${n}/(${ID})(?![0-9])`, 'g');
const tagged = uniq(gitGrep('spec: .*', TESTS).flatMap((l) => [...l.matchAll(tagRe)].map((m) => m[1])));
const scenarios = bddDir
  ? uniq(gitGrep(`@spec-${n}-(AC|RISK|EDGE|INV)-[0-9]+`,[`:(top,glob)${bddDir.replace(/\/+$/, '')}/features/**/*.feature`]).map((l) => l.replace(`@spec-${n}-`, '')))
  : [];
const covered = new Set([...tagged, ...scenarios]);

const uncovered = declared.filter((id) => !covered.has(id));
const orphans = [...covered].filter((id) => !declared.includes(id)).sort(byId);
const acsWithoutScenario = bddDir ? acs.filter((id) => !scenarios.includes(id)) : [];

const line = (name, xs) => console.log(`${name}: ${xs.length ? xs.join(' ') : '(none)'}`);
line('declared', declared);
line('tagged', tagged);
if (bddDir) line('scenarios', scenarios);
line('uncovered', uncovered);
line('orphans', orphans);
if (bddDir) line('acs-without-scenario', acsWithoutScenario);
process.exit(uncovered.length || orphans.length || acsWithoutScenario.length ? 1 : 0);
