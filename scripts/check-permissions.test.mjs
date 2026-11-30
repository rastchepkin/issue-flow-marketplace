#!/usr/bin/env node
// Regression tests for scripts/check-permissions.mjs. Each case plants a command
// the checker once missed (or wrongly flagged) and states what it must report.
//
// Usage: node scripts/check-permissions.test.mjs   (exit 1 on any failure)

import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkMarkdown, loadRules, ruleMatcher } from './check-permissions.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const rules = loadRules(root);
const B = '```';
let failed = 0;

const sh = (body, lang = 'bash') => `${B}${lang}\n${body}\n${B}\n`;
const run = (md) => checkMarkdown('t.md', md, rules);

// expect: a substring every finding list must contain, or null for "no findings"
function t(name, md, expect) {
  const f = run(md);
  const ok = expect === null ? f.length === 0 : f.some((x) => x.includes(expect));
  if (!ok) {
    failed++;
    console.log(`FAIL ${name}\n  expected ${expect === null ? 'no findings' : JSON.stringify(expect)}\n  got ${JSON.stringify(f, null, 2)}`);
  }
}
function m(name, rule, cmd, want) {
  if (ruleMatcher(rule)(cmd) !== want) { failed++; console.log(`FAIL ${name}: ${rule} vs "${cmd}" should be ${want}`); }
}

const DENY = 'deny rule';
const NOALLOW = 'matches no allow rule';

// 1. rule semantics
m('colon-star needs a word boundary', 'Bash(git status:*)', 'git statusx', false);
m('colon-star matches the bare command', 'Bash(git status:*)', 'git status', true);
m('colon-star matches with args', 'Bash(git status:*)', 'git status -s', true);
m('trailing space-star matches bare', 'Bash(git log *)', 'git log', true);
m('raw prefix glob', 'Bash(export BDD_*)', 'export BDD_REPORT_DIR=x', true);
m('raw prefix glob is raw', 'Bash(gh release create regression-*)', 'gh release create regression-1a2b3c4 --prerelease', true);
m('two wildcards: no bare match', 'Bash(* --help *)', 'npm --help', false);
t('word boundary in a command', sh('git statusx'), NOALLOW);

// 2. & and |& are separators
t('single & separates', sh('echo hi & rm -rf x'), DENY);
t('|& separates', sh('echo hi |& rm -rf x'), DENY);

// 3. function bodies are checked; calls to block functions prompt
t('function body', sh('f() { rm -rf x; }'), DENY);
t('function keyword body', sh('function f {\n  rm -rf x\n}'), DENY);
t('function used in a pipeline', sh('f() { sed -n p; }\necho a | f'), 'shell function f');

// 4. backticks
t('backtick substitution is parsed', sh('echo `rm -rf x`'), DENY);
t('backtick substitution is flagged', sh('echo `git status`'), 'substitution can prompt');

// 5. backslashes
t('escaped quote stays inside the string', sh('echo "a \\" ; rm -rf x"'), null);
t('escaped backslash before ;', sh('echo a\\\\; rm -rf x'), DENY);
t('even backslashes are not a continuation', sh('echo a \\\\\nrm -rf x'), DENY);
t('odd backslashes are a continuation', sh('git status \\\n  -s'), null);
t('quoted # is not a comment', sh('echo "#" ; rm -rf x'), DENY);
t('escaped # is not a comment', sh('echo \\# ; rm -rf x'), DENY);

// 6. quoted command word, leading redirect
t('quoted command word', sh('"rm" -rf x'), DENY);
t('leading redirect', sh('</dev/null rm -rf x'), DENY);

// 7. fences
t('sh fence', sh('rm -rf x', 'sh'), DENY);
t('shell fence, any case', sh('rm -rf x', 'Shell'), DENY);
t('tilde fence', '~~~bash\nrm -rf x\n~~~\n', DENY);
t('longer fence closes only on >= length', '````bash\n```\nrm -rf x\n````\n', DENY);
t('console fence', sh('$ rm -rf x\noutput line', 'console'), DENY);
t('powershell fence fails', sh('Remove-Item x', 'powershell'), 'PowerShell');
t('unlabeled fence with a CLI', `${B}\ngit status\n${B}\n`, 'unlabeled fence');
t('unlabeled fence with prose', `${B}\nmcp__github__issue_read(x)\n${B}\n`, null);
t('unclosed fence', '```bash\necho $NOPE\n', 'never closed');
t('unclosed fence is var-checked', '```bash\necho $NOPE\n', '$NOPE is read');

// 8. multi-line quotes, heredocs
t('multi-line double quote', sh('echo "one\ntwo ; rm -rf x"'), null);
t('multi-line single quote', sh("echo 'one\ntwo ; rm -rf x'"), null);
t('quoted heredoc body is skipped', sh("cat <<'EOF'\nrm -rf x\n$NOPE\nEOF"), null);
t('unquoted heredoc body expands vars', sh('cat <<EOF\n$NOPE\nEOF'), '$NOPE is read');
t('command after a heredoc', sh("cat <<'EOF'\nx\nEOF\nrm -rf y"), DENY);

// 9. writes and redirects
t('sort -o anywhere', sh('sort -k1 a -o b'), NOALLOW);
t('sort --output=', sh('sort --output=b a'), NOALLOW);
t('sed -i in a cluster', sh('sed -ni s/a/b/ f'), NOALLOW);
t('sed --in-place', sh('sed --in-place s/a/b/ f'), NOALLOW);
t('redirect to a variable', sh('T=x\necho a > "$T/f"'), 'shell variable');
t('redirect to ~', sh('echo a > ~/f'), 'starts with ~');
t('redirect to an absolute path', sh('echo a > /tmp/f'), 'absolute path');
t('redirect to a glob', sh('echo a > *.txt'), 'glob');
t('redirect out of the project', sh('echo a > ../f'), 'outside the project');
t('stderr redirect to a variable', sh('T=x\ngit status 2> $T'), 'shell variable');
t('redirect to /dev/null is fine', sh('git status > /dev/null 2>&1'), null);
t('redirect in the project is fine', sh('echo a > out.txt'), null);
t('cd out of the project', sh('cd ../other'), 'cd leaves the project');
t('cp inside the project (acceptEdits)', sh('cp -r a/b c/'), null);
t('cp out of the project', sh('cp -r a /etc/x'), NOALLOW);

// 10. inline prose
t('inline span is split', 'Run `echo hi && rm -rf x` now.\n', DENY);
t('inline: distant negation does not hide', 'Do not worry: run `gh pr merge 5 --admin` now.\n', DENY);
t('inline: adjacent negation hides', 'Never run `gh pr merge 5 --admin`.\n', null);
t('inline: "not pre-approved" after the span hides', 'A bare `gh pr merge 5 --admin` is deliberately **not** pre-approved.\n', null);
t('inline: marker', 'Run `gh pr merge 5 --admin`. <!-- permission: prompts -->\n', null);

// 11. false positives the old line parser had
t('arithmetic', sh('echo $((1 + 2))'), null);
t('case patterns', sh('case "$ARGUMENTS" in\n  a) echo a ;;\n  *) echo b ;;\nesac'), null);
t('read sets every name', sh('read -r a b <<< "x y"\necho "$b"'), null);
t('escaped dollar', sh('echo \\$NOPE'), null);
t('apostrophe inside double quotes', sh('echo "it\'s $NOPE"'), '$NOPE is read');
t('double quotes inside $( )', sh('echo "$(echo ")")"'), 'substitution can prompt');
t('single quotes hide vars', sh("echo '$NOPE'"), null);
t('for loop variable', sh('for f in a b; do echo "$f"; done'), null);
t('array assignment', sh('A=(x "y z")\necho "${A[@]}"'), null);

// 12. no command files → failure
{
  const dir = mkdtempSync(join(tmpdir(), 'cp-test-'));
  try {
    mkdirSync(join(dir, 'templates'));
    copyFileSync(join(root, 'templates/settings.example.json'), join(dir, 'templates/settings.example.json'));
    mkdirSync(join(dir, 'plugins/x/commands'), { recursive: true });
    const r = spawnSync(process.execPath, [join(here, 'check-permissions.mjs'), dir], { encoding: 'utf8' });
    if (r.status !== 1) { failed++; console.log(`FAIL zero command files: exit ${r.status}\n${r.stdout}${r.stderr}`); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 13. command substitution
t('$( ) is flagged', sh('X=$(git rev-parse HEAD)\necho "$X"'), 'substitution can prompt');
t('$( ) inner command is checked', sh('echo "$(rm -rf x)"'), DENY);

// rules that must hold on the real settings
t('export BDD_ line', sh('export BDD_REPORT_DIR=x/y'), null);
t('force push combined flag', sh('git push -uf origin x'), DENY);
t('push delete', sh('git push origin --delete x'), DENY);
t('legit push', sh('git push -u origin feat/12-fix-thing'), null);
t('npm publish', sh('npm publish'), DENY);

if (failed) { console.log(`\n${failed} test(s) failed.`); process.exit(1); }
console.log('OK: check-permissions regression tests pass.');
