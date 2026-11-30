#!/usr/bin/env node
// Cross-checks the command files against templates/settings.example.json.
//
// An unattended run stops on the first permission prompt nobody answers, and
// a command that a deny rule matches never runs at all. Both have slipped
// through every manual review so far, so this script checks them mechanically:
//
//   1. every mcp__github__<tool> named in plugins/**/commands/*.md is allowed;
//   2. every command in a ```bash block is matched by an allow rule or is a
//      read-only shell utility, and no deny rule matches it.
//
// Usage: node scripts/check-permissions.mjs   (exit 1 on any finding)

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const settings = JSON.parse(readFileSync(join(root, 'templates/settings.example.json'), 'utf8'));
const { allow, deny } = settings.permissions;

// Read-only or shell-internal utilities that need no allow rule in the
// example settings (Claude Code runs read-only commands without a prompt,
// and the rest are shell syntax, not programs).
const SAFE = new Set([
  'echo', 'printf', 'grep', 'sed', 'sort', 'uniq', 'comm', 'head', 'tail', 'wc',
  'cat', 'test', '[', 'true', 'false', 'set', 'export', 'for', 'do', 'done',
  'if', 'then', 'else', 'fi', 'while', 'jq', 'tr', 'cut', 'awk', 'ls', 'pwd',
  'first_id', 'read', 'date', 'mktemp', 'basename', 'dirname', 'local', 'return', 'exit', '{', '}', 'time', 'xargs',
]);

// Opt-in commands whose rules live in APPLY.md instead of the base example
// (verify-deploy needs Dokploy and curl only when DEPLOY_VERIFY is set).
// Their commands must be matched by a rule that APPLY.md spells out.
const apply = readFileSync(join(root, 'APPLY.md'), 'utf8');
const applyRules = [...apply.matchAll(/^\s*"((?:Bash\(|mcp__)(?:[^"\\]|\\.)*)",?\s*$/gm)].map((m) => m[1].replace(/\\"/g, '"'));
const optIn = { 'verify-deploy.md': applyRules };

const commandsDir = join(root, 'plugins/issue-flow/commands');
const files = readdirSync(commandsDir).filter((f) => f.endsWith('.md'));

const findings = [];
const report = (file, line, msg) => findings.push(`${file}:${line}: ${msg}`);

// Turn a "Bash(prefix:*)" / "Bash(glob*)" rule into a predicate on a command.
function ruleMatcher(rule) {
  const m = /^Bash\((.*)\)$/.exec(rule);
  if (!m) return null;
  let body = m[1];
  if (body.endsWith(':*')) {
    const prefix = body.slice(0, -2);
    return (cmd) => cmd.startsWith(prefix);
  }
  const re = new RegExp('^' + body.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return (cmd) => re.test(cmd);
}
const allowBash = allow.map(ruleMatcher).filter(Boolean);
const denyBash = deny.map((r) => [r, ruleMatcher(r)]).filter(([, f]) => f);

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

// Split a shell line into simple commands: pipes, &&, ||, ;, and $( … ).
// Quote-aware: an operator or parenthesis inside '…' or "…" is text.
function simpleCommands(line) {
  const out = [];
  // pull out $( … ) substitutions first (they may sit inside double quotes)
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
  // split on operators outside quotes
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
    let c = part.trim();
    // drop leading VAR=value / VAR+=(…) assignments and redirections
    for (let m; (m = /^[A-Za-z_][A-Za-z0-9_]*\+?=/.exec(c)); ) c = skipWord(c.slice(m[0].length)).trim();
    c = c.replace(/\s+[0-9]?>{1,2}\s*\S+/g, '').replace(/\s+<\s*\S+/g, '').trim();
    if (c) out.push(c);
  }
  return out;
}

for (const file of files) {
  const text = readFileSync(join(commandsDir, file), 'utf8');
  const lines = text.split(/\r?\n/);
  const extra = optIn[file] ?? [];
  const extraBash = extra.map(ruleMatcher).filter(Boolean);

  // 1. MCP tools, any server. A tool listed under deny is one the command
  //    names only to forbid it, so it needs no allow entry.
  lines.forEach((l, i) => {
    for (const [tool] of l.matchAll(/mcp__[a-z0-9]+__[A-Za-z_-]*[A-Za-z]/g)) {
      if (!allow.includes(tool) && !deny.includes(tool) && !extra.includes(tool)) {
        report(file, i + 1, `${tool} is not in permissions.allow${extra.length ? ' (nor in APPLY.md)' : ''}`);
      }
    }
  });

  // 2. bash blocks
  let inBash = false;
  let cont = '';
  let contStart = 0;
  lines.forEach((raw, i) => {
    const fence = /^\s*```(\w*)/.exec(raw);
    if (fence) { inBash = !inBash && fence[1] === 'bash'; cont = ''; return; }
    if (!inBash) return;
    let l = stripComment(raw).trimEnd();
    if (!cont) contStart = i + 1;
    if (l.endsWith('\\')) { cont += l.slice(0, -1) + ' '; return; }
    l = (cont + l).trim();
    cont = '';
    if (!l || /^[A-Za-z_][A-Za-z0-9_]*\(\)/.test(l)) return; // blank or function definition
    for (const cmd of simpleCommands(l)) {
      const word = cmd.split(/\s+/)[0];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || word.startsWith('<') || word.startsWith('"') || word.startsWith("'")) continue;
      for (const [rule, f] of denyBash) {
        if (f(cmd)) report(file, contStart, `\`${cmd}\` is matched by deny rule ${rule}`);
      }
      if (SAFE.has(word)) continue;
      if (![...allowBash, ...extraBash].some((f) => f(cmd))) report(file, contStart, `\`${cmd}\` matches no allow rule`);
    }
  });
}

if (findings.length) {
  console.log(findings.join('\n'));
  console.log(`\n${findings.length} finding(s).`);
  process.exit(1);
}
console.log(`OK: ${files.length} command files match templates/settings.example.json.`);
