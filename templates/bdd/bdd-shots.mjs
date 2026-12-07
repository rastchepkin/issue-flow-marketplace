#!/usr/bin/env node
// issue-flow BDD screenshots: pulls the per-step screenshots out of a Cucumber JSON report into PNG files,
// so a reviewer (the UX review of /work-on-issue step 3.5c) can open them one by one.
//
//   node bdd-shots.mjs <report.json> --out <dir> [--grep "<tag regex>"]
//
// fixtures.ts attaches a full-page screenshot to every Given/When/Then step of a UI scenario; the JSON
// reporter stores them base64-encoded under each step's `embeddings`. This writes
//   <dir>/<nn>-<scenario>/<mm>-<keyword>-<step>.png
// and <dir>/index.md, which lists every scenario with its tags, its steps in order, each step's result and
// its screenshot path. --grep keeps only scenarios with a tag matching the regex (e.g. "^@spec-12-").
// Use --out, not a shell redirect. Exit code: 0 when at least one screenshot was written, 1 when none was
// (no UI scenario in scope: an @api-only issue, or a broken run), 2 on bad input.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const outDir = opt('--out');
if (!file || !outDir) {
  console.error('usage: node bdd-shots.mjs <report.json> --out <dir> [--grep "<tag regex>"]');
  process.exit(2);
}
let grep;
try {
  grep = opt('--grep') ? new RegExp(opt('--grep')) : undefined;
} catch (e) {
  console.error(`bad --grep: ${e.message}`);
  process.exit(2);
}

let features;
try {
  features = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`cannot read ${file}: ${e.message}`);
  process.exit(2);
}

const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'x';
const pad = (n) => String(n).padStart(2, '0');
const isHook = (s) => s.hidden === true || /^(before|after)$/i.test(String(s.keyword ?? '').trim());

mkdirSync(outDir, { recursive: true });
const index = [`# Step screenshots — ${file}`, ''];
let scenarioNo = 0;
let written = 0;

for (const f of features) {
  const featureTags = (f.tags ?? []).map((t) => t.name);
  for (const el of f.elements ?? []) {
    if (el.type === 'background') continue;
    const tags = [...new Set([...featureTags, ...(el.tags ?? []).map((t) => t.name)])];
    if (grep && !tags.some((t) => grep.test(t))) continue;
    scenarioNo += 1;
    const dir = `${pad(scenarioNo)}-${slug(el.name)}`;
    index.push(`## ${el.name}`, `\`${f.uri}:${el.line}\` · ${tags.join(' ')}`, '');
    let stepNo = 0;
    for (const s of el.steps ?? []) {
      const shots = (s.embeddings ?? []).filter((e) => e.mime_type === 'image/png');
      if (isHook(s) && shots.length === 0) continue;
      stepNo += 1;
      const label = isHook(s) ? 'hook' : `${String(s.keyword ?? '').trim()} ${s.name ?? ''}`.trim();
      const status = s.result?.status ?? 'unknown';
      if (shots.length === 0) {
        index.push(`${stepNo}. ${label} — ${status} — no screenshot`);
        continue;
      }
      shots.forEach((e, k) => {
        const name = `${pad(stepNo)}${shots.length > 1 ? `-${k + 1}` : ''}-${slug(label)}.png`;
        mkdirSync(join(outDir, dir), { recursive: true });
        writeFileSync(join(outDir, dir, name), Buffer.from(e.data, 'base64'));
        written += 1;
        index.push(`${stepNo}. ${label} — ${status} — \`${dir}/${name}\``);
      });
    }
    index.push('');
  }
}

if (scenarioNo === 0) index.push('_No scenario matched._', '');
writeFileSync(join(outDir, 'index.md'), index.join('\n'));
console.log(`${written} screenshot(s) from ${scenarioNo} scenario(s) → ${join(outDir, 'index.md')}`);
process.exit(written > 0 ? 0 : 1);
