#!/usr/bin/env node
// Cross-checks the command files against templates/settings.example.json.
//
// An unattended run stops on the first permission prompt nobody answers, and
// a command that a deny rule matches never runs at all. Both have slipped
// through every manual review so far, so this script checks them mechanically:
//
//   1. every mcp__<server>__<tool> named in plugins/**/commands/*.md is allowed
//      (or explicitly denied, when the file names it only to forbid it);
//   2. every command in a ```bash block is matched by an allow rule or is a
//      read-only shell utility, and no deny rule matches it;
//   3. every command written inline in prose (`git …`, `gh …`, `rm …`) passes
//      the same check, unless its line says it prompts on purpose
//      (<!-- permission: prompts -->) or it is quoted as forbidden;
//   4. no ```bash block reads a shell variable that only an earlier block
//      sets: each Bash tool call starts a fresh shell.
//
// Usage: node scripts/check-permissions.mjs   (exit 1 on any finding)

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const settings = JSON.parse(readFileSync(join(root, 'templates/settings.example.json'), 'utf8'));
const { allow, deny } = settings.permissions;

// Read-only utilities that need no allow rule in the example settings
// (Claude Code runs read-only commands without a prompt).
const SAFE = new Set([
  'echo', 'printf', 'grep', 'sed', 'sort', 'uniq', 'comm', 'head', 'tail', 'wc',
  'cat', 'test', '[', 'true', 'false', 'jq', 'tr', 'cut', 'awk', 'ls', 'pwd',
  'read', 'date', 'basename', 'dirname', 'return', 'exit', 'set', 'local',
]);
// `export` is deliberately not in SAFE: the docs do not list it as read-only,
// so every export the commands use needs a rule (settings: Bash(export BDD_:*)).
// Leading assignments Claude Code strips before allow matching. The docs name
// only NODE_ENV and say the list is fixed; any other `VAR=x cmd` must match a
// rule as written. Deny rules match past any leading assignment.
const STRIPPED_ENV = new Set(['NODE_ENV']);
// Shell keywords and wrappers. They are not commands: the command is what follows.
const PREFIX_WORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'done', 'fi']);
// Wrappers Claude Code strips before matching (documented, fixed list).
const WRAPPERS = new Set(['time', 'nohup', 'command', 'builtin', 'noglob']);
// Words that start a construct with no command of its own on that line.
const SKIP_WORDS = new Set(['for', 'case', 'esac', 'function']);
// A command whose first word is one of these is not read-only even if the word is in SAFE.
const WRITES = [/^sed\s+(-\w*\s+)*-i/, /^sort\s.*\s-o\s/, /^awk\s.*-i\s*inplace/];

// Opt-in commands whose rules live in APPLY.md instead of the base example
// (verify-deploy needs Dokploy and curl only when DEPLOY_VERIFY is set).
// The JSON snippet there has an "allow" and a "deny" list; keep them apart.
const apply = readFileSync(join(root, 'APPLY.md'), 'utf8');
const applyRules = { allow: [], deny: [] };
for (const [, body] of apply.matchAll(/```json\r?\n([\s\S]*?)```/g)) {
  if (!/"(allow|deny)"\s*:/.test(body)) continue;
  const parsed = JSON.parse(`{${body}}`);
  applyRules.allow.push(...(parsed.allow ?? []));
  applyRules.deny.push(...(parsed.deny ?? []));
}
const optIn = { 'verify-deploy.md': applyRules };

const commandsDir = join(root, 'plugins/issue-flow/commands');
const files = readdirSync(commandsDir).filter((f) => f.endsWith('.md'));

const findings = [];
const report = (file, line, msg) => findings.push(`${file}:${line}: ${msg}`);

// <PR>, <DEPLOY_<ENV>_BASE_URL>: template placeholders, not redirections.
// Commands and rules both get them replaced the same way, so they still match.
function placeholders(s) {
  for (let prev; prev !== s; ) { prev = s; s = s.replace(/<[A-Za-z][^<>\s]*>/g, PH); }
  return s;
}
// A command that is itself a placeholder (`<TEST_CMD>`, `<BDD_GEN_CMD>`) is the
// project's own command from flow.config; the settings template cannot know it.
const PH = '⟨P⟩';

// Turn a "Bash(prefix:*)" / "Bash(glob*)" rule into a predicate on a command.
function ruleMatcher(rule) {
  const m = /^Bash\((.*)\)$/.exec(rule);
  if (!m) return null;
  const body = placeholders(m[1]);
  if (body.endsWith(':*')) {
    const prefix = body.slice(0, -2);
    return (cmd) => cmd.startsWith(prefix);
  }
  const re = new RegExp('^' + body.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return (cmd) => re.test(cmd);
}
const matchers = (rules) => rules.map((r) => [r, ruleMatcher(r)]).filter(([, f]) => f);

// Drop one shell word (quote- and paren-aware) from the start of s.
function skipWord(s) {
  let i = 0, q = null, depth = 0;
  for (; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (/\s/.test(ch) && depth <= 0) break;
  }
  return s.slice(i);
}

// Strip a trailing # comment: only an unquoted # that starts a word.
function stripComment(line) {
  for (let i = 0, q = null; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

// Drop keywords and wrappers from the front of a simple command, so the
// command they introduce is what gets checked.
function unwrap(c) {
  for (;;) {
    const word = c.split(/\s+/)[0];
    if (PREFIX_WORDS.has(word) || WRAPPERS.has(word)) { c = c.slice(word.length).trim(); continue; }
    // timeout <duration>, nice [-n N], stdbuf -oL …: wrapper plus its options
    if (word === 'timeout' || word === 'nice' || word === 'stdbuf') {
      c = c.slice(word.length).trim();
      while (/^-/.test(c)) { const opt = c.split(/\s+/)[0]; c = c.slice(opt.length).trim(); if (opt === '-n') c = skipWord(c).trim(); }
      if (word === 'timeout') c = skipWord(c).trim();
      continue;
    }
    // only a bare xargs is stripped; `xargs -n1 cmd` is matched as written
    if (word === 'xargs' && !/^xargs\s+-/.test(c)) { c = c.slice(word.length).trim(); continue; }
    return c;
  }
}

// Split a shell line into simple commands: pipes, &&, ||, ;, and $( … ).
// Quote-aware: an operator or parenthesis inside '…' or "…" is text.
// A leading VAR=value prefix is kept: Claude Code matches the command text
// as written, so `X=1 uv run …` is not covered by `Bash(uv run:*)`.
// A line that is only assignments (no command) yields nothing.
function simpleCommands(line) {
  const out = [];
  const subs = [];
  let flat = '';
  for (let i = 0, q = null; i < line.length; i++) {
    const ch = line[i];
    if (q === "'") { flat += ch; if (ch === "'") q = null; continue; }
    if (ch === "'" && q === null) { q = "'"; flat += ch; continue; }
    if (ch === '"') { q = q === '"' ? null : '"'; flat += ch; continue; }
    if (ch === '$' && line[i + 1] === '(') {
      let depth = 1, j = i + 2, sq = false;
      for (; j < line.length && depth; j++) {
        if (line[j] === "'") sq = !sq;
        else if (!sq && line[j] === '(') depth++;
        else if (!sq && line[j] === ')') depth--;
      }
      subs.push(line.slice(i + 2, j - 1));
      flat += 'SUBST';
      i = j - 1;
      continue;
    }
    flat += ch;
  }
  for (const s of subs) out.push(...simpleCommands(s));
  const parts = [];
  let cur = '';
  for (let i = 0, q = null; i < flat.length; i++) {
    const ch = flat[i];
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '|' || ch === ';' || (ch === '&' && flat[i + 1] === '&')) {
      parts.push(cur); cur = '';
      if (flat[i + 1] === ch) i++;
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  for (const part of parts) {
    let c = unwrap(placeholders(part.trim()));
    // a pure assignment (VAR=value VAR+=(…) …) runs no command
    let rest = c;
    for (let m; (m = /^[A-Za-z_][A-Za-z0-9_]*\+?=/.exec(rest)); ) rest = skipWord(rest.slice(m[0].length)).trim();
    if (!rest) continue;
    c = c.replace(/\s+[0-9]?>{1,2}\s*\S+/g, '').replace(/\s+<\s*\S+/g, '').trim();
    if (c) out.push(c);
  }
  return out;
}

// Drop leading VAR=value assignments; `only` limits which names are dropped.
function stripAssignments(c, only) {
  for (let m; (m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(c)) && (!only || only.has(m[1])); ) c = skipWord(c.slice(m[0].length)).trim();
  return c;
}

// Check one simple command; return a list of messages.
function checkCommand(cmd, allowM, denyM, funcs = new Set()) {
  const msgs = [];
  const bare = stripAssignments(cmd);           // what deny rules see
  const forAllow = stripAssignments(cmd, STRIPPED_ENV); // what allow rules see
  const word = bare.split(/\s+/)[0];
  if (SKIP_WORDS.has(word) || word.startsWith(PH) || word.startsWith('"') || word.startsWith("'") || word.startsWith('<')) return msgs;
  if (/^[A-Za-z_][A-Za-z0-9_]*\(\)/.test(bare) || funcs.has(word)) return msgs; // a function this block defines
  for (const [rule, f] of denyM) if (f(bare)) msgs.push(`\`${cmd}\` is matched by deny rule ${rule}`);
  if (forAllow === bare && SAFE.has(word) && !WRITES.some((re) => re.test(bare))) return msgs;
  if (!allowM.some(([, f]) => f(forAllow))) {
    msgs.push(`\`${cmd}\` matches no allow rule${forAllow !== bare ? ' (Claude Code does not strip that VAR= prefix before allow matching)' : ''}`);
  }
  return msgs;
}

// CLIs whose inline mentions in prose are instructions worth checking.
const INLINE_CLI = /^(git|gh|npm|npx|uv|rm|zip|curl|node|pytest|powershell|mktemp)\s/;
// A line that quotes a command as forbidden or deliberately unapproved.
const NEGATED = /\b(never|not|no|denied|deny|forbidden|instead of|rather than|refuses?|without)\b|⚠️/i;

for (const file of files) {
  const text = readFileSync(join(commandsDir, file), 'utf8');
  const lines = text.split(/\r?\n/);
  const extra = optIn[file] ?? { allow: [], deny: [] };
  const allowAll = [...allow, ...extra.allow];
  const denyAll = [...deny, ...extra.deny];
  const allowM = matchers(allowAll);
  const denyM = matchers(denyAll);

  // 1. MCP tools, any server.
  lines.forEach((l, i) => {
    for (const [tool] of l.matchAll(/mcp__[A-Za-z0-9_-]+?__[A-Za-z0-9_-]*[A-Za-z0-9]/g)) {
      if (!allowAll.includes(tool) && !denyAll.includes(tool)) {
        report(file, i + 1, `${tool} is not in permissions.allow${extra.allow.length ? ' (nor in APPLY.md)' : ''}`);
      }
      if (allowAll.includes(tool) && denyAll.includes(tool)) report(file, i + 1, `${tool} is both allowed and denied`);
    }
  });

  // 2 + 4. bash blocks
  let inBash = false, inFence = false;
  let cont = '', contStart = 0;
  let block = [], blockStart = 0, funcs = new Set();
  lines.forEach((raw, i) => {
    const fence = /^\s*```(\w*)/.exec(raw);
    if (fence) {
      if (inBash) checkVars(file, blockStart, block);
      inFence = !inFence;
      inBash = inFence && fence[1] === 'bash';
      cont = ''; block = []; blockStart = i + 2; funcs = new Set();
      return;
    }
    if (!inFence) { checkInline(file, i + 1, raw, allowM, denyM); return; }
    if (!inBash) return;
    let l = stripComment(raw).trimEnd();
    block.push(l);
    if (!cont) contStart = i + 1;
    if (l.endsWith('\\')) { cont += l.slice(0, -1) + ' '; return; }
    l = (cont + l).trim();
    cont = '';
    if (!l) return;
    const fn = /^([A-Za-z_][A-Za-z0-9_]*)\(\)/.exec(l);
    if (fn) funcs.add(fn[1]);
    for (const cmd of simpleCommands(l)) for (const msg of checkCommand(cmd, allowM, denyM, funcs)) report(file, contStart, msg);
  });
}

// 3. inline `command` spans in prose
function checkInline(file, lineNo, raw, allowM, denyM) {
  if (/<!--\s*permission:\s*prompts\s*-->/.test(raw)) return;
  for (const m of raw.matchAll(/`([^`]+)`/g)) {
    // <PR>-style placeholders are text, not redirections
    const cmd = placeholders(m[1].trim());
    // a bare tool mention (`gh`, `gh release`) is not an instruction to run something
    if (!INLINE_CLI.test(cmd) || cmd.split(/\s+/).length < 3) continue;
    // the sentence around the span: forbidden or unapproved on purpose → skip
    const from = raw.lastIndexOf('. ', m.index) + 1;
    const to = raw.indexOf('. ', m.index + m[0].length);
    const sentence = raw.slice(from, to < 0 ? raw.length : to).replace(m[0], '');
    if (NEGATED.test(sentence)) continue;
    for (const c of simpleCommands(cmd)) for (const msg of checkCommand(c, allowM, denyM)) report(file, lineNo, `inline ${msg}`);
  }
}

// 4. a variable read in a block must be set in that block (fresh shell per call)
function checkVars(file, start, block) {
  const text = block.join('\n').replace(/'[^']*'/g, '');
  const set = new Set(['ARGUMENTS', 'HOME', 'PATH', 'PWD', 'TEMP', 'TMPDIR']);
  for (const [, v] of text.matchAll(/(?:^|[\s;(])(?:export\s+|local\s+)?([A-Za-z_][A-Za-z0-9_]*)\+?=/gm)) set.add(v);
  for (const [, v] of text.matchAll(/\bfor\s+([A-Za-z_]\w*)\s+in\b/g)) set.add(v);
  for (const [, v] of text.matchAll(/\bread\s+(?:-\w+\s+)*([A-Za-z_]\w*)/g)) set.add(v);
  const reported = new Set();
  for (const [, v] of text.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (set.has(v) || reported.has(v)) continue;
    reported.add(v);
    report(file, start, `$${v} is read in this bash block but never set in it (each Bash call starts a fresh shell)`);
  }
}

if (findings.length) {
  console.log(findings.join('\n'));
  console.log(`\n${findings.length} finding(s).`);
  process.exit(1);
}
console.log(`OK: ${files.length} command files match templates/settings.example.json.`);
