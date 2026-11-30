#!/usr/bin/env node
// Cross-checks the command files against templates/settings.example.json.
//
// An unattended run stops on the first permission prompt nobody answers, and
// a command that a deny rule matches never runs at all. Both have slipped
// through every manual review so far, so this script checks them mechanically:
//
//   1. every mcp__<server>__<tool> named in plugins/*/commands/*.md is allowed
//      (or explicitly denied, when the file names it only to forbid it);
//   2. every command in a shell code block (```bash, sh, shell, zsh, console;
//      ``` or ~~~ fences) is matched by an allow rule or is a read-only shell
//      utility, and no deny rule matches it. Each block is parsed as a whole:
//      quotes and heredocs may span lines, and every simple command after
//      ; & && || | |& and newlines is checked on its own, including function
//      bodies, $( … ) and ` … ` substitutions;
//   3. commands that prompt even when a rule allows them are flagged:
//      $( … ) / ` … ` / <( … ) substitutions, calls to a shell function the
//      block defines, redirects to a variable / ~ / absolute / glob / ../ path,
//      sed -i and sort -o writes, and cd out of the project;
//   4. every command written inline in prose (`git …`, `gh …`, `rm …`) passes
//      the same check, unless its line says it prompts on purpose
//      (<!-- permission: prompts -->) or the span is quoted as forbidden
//      ("never `…`", "`…` is not pre-approved");
//   5. no shell block reads a variable that only an earlier block sets: each
//      Bash tool call starts a fresh shell;
//   6. PowerShell blocks fail (the settings have no PowerShell(...) rules), and
//      an unlabeled fence that starts with a CLI command must be labeled.
//
// Usage: node scripts/check-permissions.mjs   (exit 1 on any finding)
// Regression tests: node scripts/check-permissions.test.mjs

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PH = '⟨P⟩';

// <PR>, <DEPLOY_<ENV>_BASE_URL>: template placeholders, not redirections.
// Commands and rules both get them replaced the same way, so they still match.
// A command that is itself a placeholder (`<TEST_CMD>`) is the project's own
// command from flow.config; the settings template cannot know it.
export function placeholders(s) {
  for (let prev; prev !== s; ) { prev = s; s = s.replace(/<[A-Za-z][^<>\s]*>/g, PH); }
  return s;
}

// Read-only utilities that need no allow rule (Claude Code runs read-only
// commands without a prompt).
const SAFE = new Set([
  'echo', 'printf', 'grep', 'sed', 'sort', 'uniq', 'comm', 'head', 'tail', 'wc',
  'cat', 'test', '[', '[[', 'true', 'false', ':', 'jq', 'tr', 'cut', 'awk', 'ls', 'pwd',
  'read', 'date', 'basename', 'dirname', 'return', 'exit', 'set', 'local',
]);
// `export` is deliberately not in SAFE: the docs do not list it as read-only,
// so every export the commands use needs a rule (settings: Bash(export BDD_*)).
// Leading assignments Claude Code strips before allow matching. The docs name
// only NODE_ENV-like variables; any other `VAR=x cmd` must match a rule as
// written. Deny rules match past any leading assignment.
const STRIPPED_ENV = new Set(['NODE_ENV']);
// Shell keywords: not commands, the command is what follows.
const PREFIX_WORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'done', 'fi']);
// Wrappers Claude Code strips before matching (documented, fixed list).
const WRAPPERS = new Set(['time', 'nohup', 'command', 'builtin', 'noglob']);
// Commands acceptEdits mode runs without a prompt when every path is in the project.
const ACCEPT_EDITS = new Set(['mkdir', 'touch', 'mv', 'cp']);
// CLIs whose inline mentions in prose are instructions worth checking.
const INLINE_CLI = new Set(['git', 'gh', 'npm', 'npx', 'uv', 'rm', 'zip', 'curl', 'node', 'pytest', 'powershell', 'mktemp', 'cp', 'mv', 'export', 'sleep']);
const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'console']);
const PS_LANGS = new Set(['powershell', 'ps1', 'pwsh', 'ps']);
// Variables a block may read without setting them.
const PRESET = ['ARGUMENTS', 'HOME', 'PATH', 'PWD', 'OLDPWD', 'TEMP', 'TMPDIR', 'RANDOM', 'IFS'];

// ---------------------------------------------------------------- rules

// Turn a "Bash(prefix:*)" / "Bash(glob)" rule into a predicate on a command.
// Semantics from code.claude.com/docs/en/permissions:
//   `x:*` == `x *`: a word boundary after x (`x` alone or `x …`);
//   a trailing ` *` that is the only wildcard also matches the bare command;
//   `x*` (no space) is a raw prefix; `*` matches any text, spaces included.
export function ruleMatcher(rule) {
  const m = /^Bash\(([\s\S]*)\)$/.exec(rule);
  if (!m) return null;
  let body = placeholders(m[1]);
  if (body.endsWith(':*')) body = body.slice(0, -2) + ' *';
  const esc = (p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const stars = body.split('*').length - 1;
  let re;
  if (stars === 1 && body.endsWith(' *')) re = esc(body.slice(0, -2)) + '(?: [\\s\\S]*)?';
  else re = body.split('*').map(esc).join('[\\s\\S]*');
  const rx = new RegExp('^' + re + '$');
  return (cmd) => rx.test(cmd);
}
const matchers = (rules) => rules.map((r) => [r, ruleMatcher(r)]).filter(([, f]) => f);

// ---------------------------------------------------------------- lexer

// Lex shell source into tokens: words, redirects, operators. Records every
// variable read and every command substitution in ctx. With stopParen the
// scan ends at the first unmatched `)` (the end of a $( … )).
function lex(src, ctx, i0 = 0, line0 = 1, stopParen = false) {
  const toks = [];
  const pending = []; // heredocs whose bodies start after the next newline
  let i = i0, line = line0, depth = 0;
  const n = src.length;
  const err = (msg, l = line) => ctx.errors.push({ line: l, msg });
  const nl = (s) => (s.match(/\n/g) || []).length;

  function expansion() {
    const st = i, startLine = line;
    if (src[i] === '`') {
      let j = i + 1, inner = '';
      while (j < n && src[j] !== '`') {
        if (src[j] === '\\' && j + 1 < n) { inner += '`$\\'.includes(src[j + 1]) ? src[j + 1] : src[j] + src[j + 1]; j += 2; continue; }
        inner += src[j]; j++;
      }
      if (j >= n) err('unclosed ` … ` command substitution');
      const sub = lex(inner, ctx, 0, line);
      ctx.subs.push({ kind: '`', line: startLine, raw: src.slice(st, Math.min(j + 1, n)), toks: sub.toks });
      line += nl(src.slice(i, j));
      i = Math.min(j + 1, n);
      return src.slice(st, i);
    }
    const nx = src[i + 1];
    if (nx === '(' && src[i + 2] === '(') { // $(( arithmetic )): no command
      let d = 0, j = i + 1;
      for (; j < n; j++) { if (src[j] === '(') d++; else if (src[j] === ')' && --d === 0) break; }
      const inner = src.slice(i + 3, j - 1);
      for (const [, v] of inner.matchAll(/\$\{?([A-Za-z_]\w*)/g)) ctx.reads.push({ name: v, line });
      line += nl(src.slice(i, j));
      i = Math.min(j + 1, n);
      return src.slice(st, i);
    }
    if (nx === '(') {
      const r = lex(src, ctx, i + 2, line, true);
      ctx.subs.push({ kind: '$(', line: startLine, raw: src.slice(st, r.end), toks: r.toks });
      i = r.end; line = r.line;
      return src.slice(st, i);
    }
    if (nx === '{') {
      let d = 0, j = i + 1, q = null;
      for (; j < n; j++) {
        const c = src[j];
        if (q) { if (c === '\\') j++; else if (c === q) q = null; continue; }
        if (c === "'" || c === '"') q = c;
        else if (c === '{') d++;
        else if (c === '}' && --d === 0) break;
      }
      const inner = src.slice(i + 2, j);
      const m = /^[#!]?([A-Za-z_]\w*)/.exec(inner);
      if (m) ctx.reads.push({ name: m[1], line });
      const rest = m ? inner.slice(m[0].length) : inner;
      if (/[$`]/.test(rest)) lex('"' + rest.replace(/"/g, '\\"') + '"', ctx, 0, line);
      line += nl(src.slice(i, j));
      i = Math.min(j + 1, n);
      return src.slice(st, i);
    }
    const m = /^[A-Za-z_]\w*/.exec(src.slice(i + 1, i + 200));
    if (m) { ctx.reads.push({ name: m[0], line }); i += 1 + m[0].length; return src.slice(st, i); }
    if (nx && /[0-9@*#?$!-]/.test(nx)) { i += 2; return src.slice(st, i); }
    i++;
    return '$';
  }

  function readWord() {
    let raw = '', value = '', quoted = false;
    const startLine = line;
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        if (src[i + 1] === '\n') { i += 2; line++; continue; }
        if (src[i + 1] === '\r' && src[i + 2] === '\n') { i += 3; line++; continue; }
        if (i + 1 >= n) { raw += c; value += c; i++; continue; }
        raw += c + src[i + 1]; value += src[i + 1]; quoted = true; i += 2; continue;
      }
      if (c === "'") {
        let e = src.indexOf("'", i + 1);
        if (e < 0) { err('unclosed single quote'); e = n; }
        const body = src.slice(i + 1, e);
        raw += src.slice(i, e + 1); value += body; line += nl(body); i = e + 1; quoted = true; continue;
      }
      if (c === '$' && src[i + 1] === "'") { // $'ANSI-C'
        let j = i + 2;
        while (j < n && src[j] !== "'") { if (src[j] === '\\') j++; j++; }
        if (j >= n) err('unclosed $\' quote');
        raw += src.slice(i, j + 1); value += src.slice(i + 2, j); line += nl(src.slice(i, j)); i = j + 1; quoted = true; continue;
      }
      if (c === '"') {
        raw += '"'; i++; quoted = true;
        while (i < n && src[i] !== '"') {
          const d = src[i];
          if (d === '\\' && i + 1 < n) {
            if (src[i + 1] === '\n') { i += 2; line++; continue; }
            raw += d + src[i + 1]; value += '$`"\\'.includes(src[i + 1]) ? src[i + 1] : d + src[i + 1]; i += 2; continue;
          }
          if (d === '$' || d === '`') { const r = expansion(); raw += r; value += r; continue; }
          if (d === '\n') line++;
          raw += d; value += d; i++;
        }
        if (i >= n) err('unclosed double quote', startLine);
        else { raw += '"'; i++; }
        continue;
      }
      if (c === '$' || c === '`') { const r = expansion(); raw += r; value += r; continue; }
      if ((c === '<' || c === '>') && src[i + 1] === '(' && raw === '') { // process substitution
        const st = i;
        const r = lex(src, ctx, i + 2, line, true);
        ctx.subs.push({ kind: c + '(', line, raw: src.slice(st, r.end), toks: r.toks });
        raw += src.slice(st, r.end); value += src.slice(st, r.end); i = r.end; line = r.line; continue;
      }
      if (c === '(' && /^[A-Za-z_]\w*\+?=$/.test(raw)) { // NAME=( array … )
        const st = i;
        const r = lex(src, ctx, i + 1, line, true);
        raw += src.slice(st, r.end); value += src.slice(st, r.end); i = r.end; line = r.line; continue;
      }
      if (' \t\r\n;&|()<>'.includes(c)) break;
      raw += c; value += c; i++;
    }
    return { t: 'word', raw, value, quoted, line: startLine };
  }

  function readHeredocs(list) {
    for (const h of list) {
      const bodyLine = line;
      let body = '', closed = false;
      while (i < n) {
        let e = src.indexOf('\n', i);
        if (e < 0) e = n;
        const l = src.slice(i, e).replace(/\r$/, '');
        i = Math.min(e + 1, n); line++;
        if ((h.strip ? l.replace(/^\t+/, '') : l) === h.delim) { closed = true; break; }
        body += l + '\n';
      }
      if (!closed) err(`heredoc <<${h.delim} is never closed`, h.line);
      // an unquoted delimiter expands $VAR and $( … ) in the body
      if (!h.quoted && /[$`]/.test(body)) lex('"' + body.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"', ctx, 0, bodyLine);
    }
  }

  function readRedirect(op, fd) {
    const rline = line;
    while (src[i] === ' ' || src[i] === '\t') i++;
    if (op === '<<' || op === '<<-') {
      const w = readWord();
      pending.push({ delim: w.value, quoted: w.quoted, strip: op === '<<-', line: rline });
      toks.push({ t: 'redir', op, fd, target: w, heredoc: true, line: rline });
      return;
    }
    if ((op === '>&' || op === '<&') && /^(\d+|-)/.test(src.slice(i, i + 4))) {
      const d = /^(\d+|-)/.exec(src.slice(i, i + 12))[0];
      i += d.length;
      toks.push({ t: 'redir', op, fd, target: { raw: d, value: d }, dup: true, line: rline });
      return;
    }
    const w = readWord();
    if (!w.raw) err(`redirect ${op} has no target`, rline);
    toks.push({ t: 'redir', op, fd, target: w, line: rline });
  }

  const REDIRS = ['&>>', '&>', '<<<', '<<-', '<<', '<>', '<&', '>>', '>|', '>&', '<', '>'];
  const OPS = [';;&', ';;', ';&', '&&', '||', '|&', '|', '&', ';', '(', ')'];

  while (i < n) {
    const c = src[i];
    if (c === '\\' && src[i + 1] === '\n') { i += 2; line++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '\n') {
      toks.push({ t: 'op', v: '\n', line });
      i++; line++;
      if (pending.length) readHeredocs(pending.splice(0));
      continue;
    }
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '(' && src[i + 1] === '(') { // (( arithmetic command ))
      let d = 0, j = i;
      for (; j < n; j++) { if (src[j] === '(') d++; else if (src[j] === ')' && --d === 0) break; }
      for (const [, v] of src.slice(i, j).matchAll(/\$\{?([A-Za-z_]\w*)/g)) ctx.reads.push({ name: v, line });
      toks.push({ t: 'arith', line });
      line += nl(src.slice(i, j));
      i = Math.min(j + 1, n);
      continue;
    }
    if (!((c === '<' || c === '>') && src[i + 1] === '(')) {
      const r = REDIRS.find((o) => src.startsWith(o, i));
      if (r) { i += r.length; readRedirect(r, null); continue; }
      const o = OPS.find((x) => src.startsWith(x, i));
      if (o) {
        if (o === '(') depth++;
        if (o === ')') {
          if (stopParen && depth === 0) return { toks, end: i + 1, line };
          depth--;
        }
        toks.push({ t: 'op', v: o, line });
        i += o.length;
        continue;
      }
    }
    const w = readWord();
    if (/^\d+$/.test(w.raw) && (src[i] === '<' || src[i] === '>')) { // 2>file, 3<&0
      const r = REDIRS.find((o) => src.startsWith(o, i));
      i += r.length;
      readRedirect(r, w.raw);
      continue;
    }
    if (w.raw === '' && i < n) { err(`cannot parse near "${src.slice(i, i + 20)}"`); i++; continue; }
    toks.push(w);
  }
  if (stopParen) err('unclosed $( … )');
  if (pending.length) readHeredocs(pending.splice(0));
  return { toks, end: n, line };
}

// ---------------------------------------------------------------- commands

// Split tokens into simple commands. Keywords, case patterns, for headers,
// function headers and assignments are consumed here; what remains is a
// command Claude Code would match against the rules. Variables that the
// block sets are added to info.sets, functions it defines to info.funcs.
function collect(toks, info, sub) {
  const segs = [];
  let cur = { words: [], redirs: [], line: null };
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === 'word') {
      if (!cur.words.length && toks[k + 1]?.v === '(' && toks[k + 2]?.v === ')') { // name() { … }
        info.funcs.add(t.value); k += 2; continue;
      }
      cur.line ??= t.line;
      cur.words.push(t);
      if (t.value === '[[' && !t.quoted && cur.words.length === 1) { // [[ … ]] is one test, && inside it is not a separator
        for (k++; k < toks.length; k++) {
          const u = toks[k];
          cur.words.push(u.t === 'word' ? u : { t: 'word', raw: u.v ?? u.op ?? '', value: u.v ?? u.op ?? '' });
          if (u.t === 'word' && u.value === ']]') break;
        }
      }
      continue;
    }
    if (t.t === 'redir') { cur.line ??= t.line; cur.redirs.push(t); continue; }
    if (t.t === 'arith') { cur.line ??= t.line; continue; }
    cur.term = t.v;
    segs.push(cur);
    cur = { words: [], redirs: [], line: null };
  }
  segs.push(cur);

  const caseStack = [];
  for (const s of segs) {
    let words = s.words.slice();
    const top = caseStack[caseStack.length - 1];
    if (top?.expect) {
      if (!words.length && !s.redirs.length) continue;
      if (words[0]?.value === 'esac') { caseStack.pop(); words.shift(); }
      else if (s.term === ')') { top.expect = false; continue; } // the pattern of a case item
    }
    if (caseStack.length && [';;', ';&', ';;&'].includes(s.term)) caseStack[caseStack.length - 1].expect = true;
    while (words.length && !words[0].quoted) {
      const w = words[0].value;
      if (PREFIX_WORDS.has(w)) { words.shift(); continue; }
      if (w === 'esac') { caseStack.pop(); words.shift(); continue; }
      break;
    }
    if (!words.length) { if (s.redirs.length) info.cmds.push({ line: s.line, words: [], assigns: [], redirs: s.redirs, sub }); continue; }
    const first = words[0].value;
    if (first === 'case' && !words[0].quoted) { caseStack.push({ expect: s.term !== ')' }); continue; }
    if ((first === 'for' || first === 'select') && !words[0].quoted) { if (words[1]) info.sets.add(words[1].value); continue; }
    if (first === 'function' && !words[0].quoted) { if (words[1]) info.funcs.add(words[1].value.replace(/\(\)$/, '')); continue; }
    words = unwrap(words);
    const assigns = [];
    while (words.length && /^[A-Za-z_]\w*\+?=/.test(words[0].raw)) {
      const a = words.shift();
      assigns.push(a);
      info.sets.add(/^[A-Za-z_]\w*/.exec(a.raw)[0]);
    }
    if (words.length) recordSets(words, info.sets);
    if (!words.length && !s.redirs.length) continue;
    info.cmds.push({ line: s.line, words, assigns, redirs: s.redirs, sub });
  }
}

// Drop wrappers from the front of a simple command (time, nohup, timeout 5, …).
function unwrap(words) {
  for (;;) {
    const w = words[0]?.value;
    if (w === undefined || words[0].quoted) return words;
    if (WRAPPERS.has(w)) { words = words.slice(1); continue; }
    if (w === 'timeout' || w === 'nice' || w === 'stdbuf') {
      let k = 1;
      while (words[k] && /^-/.test(words[k].value)) { if (words[k].value === '-n' || words[k].value === '-s' || words[k].value === '-k') k++; k++; }
      if (w === 'timeout') k++; // the duration
      words = words.slice(k);
      continue;
    }
    // only a bare xargs is stripped; `xargs -n1 cmd` is matched as written
    if (w === 'xargs' && words[1] && !/^-/.test(words[1].value)) { words = words.slice(1); continue; }
    return words;
  }
}

// Variables set by export/local/declare/readonly/read/mapfile.
function recordSets(words, sets) {
  const w = words[0].value;
  const args = words.slice(1).map((x) => x.value);
  if (['export', 'local', 'declare', 'readonly', 'typeset'].includes(w)) {
    for (const a of args) { const m = /^([A-Za-z_]\w*)/.exec(a); if (m && !a.startsWith('-')) sets.add(m[1]); }
  } else if (w === 'read') {
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (/^-[a-zA-Z]*[adinNptu]$/.test(a)) { if (a.endsWith('a') && args[k + 1]) sets.add(args[k + 1]); k++; continue; }
      if (a.startsWith('-')) continue;
      if (/^[A-Za-z_]\w*$/.test(a)) sets.add(a);
    }
  } else if (w === 'mapfile' || w === 'readarray') {
    const last = args.filter((a) => !a.startsWith('-')).pop();
    if (last && /^[A-Za-z_]\w*$/.test(last)) sets.add(last);
  }
}

// A path the project owns: relative, no variable, no glob, no `..`, no `~`.
const inRepoPath = (p) => !/[$`*?[]/.test(p) && !/^[~/\\]/.test(p) && !/^[A-Za-z]:/.test(p) && !/(^|[/\\])\.\.([/\\]|$)/.test(p);

function redirectProblem(target) {
  const t = target.raw;
  if (/^\/dev\/(null|stdout|stderr)$/.test(t) || t.startsWith(PH)) return null;
  if (/\$/.test(t)) return 'its target is a shell variable';
  if (t.startsWith('~')) return 'its target starts with ~';
  if (/^[/\\]|^[A-Za-z]:/.test(t)) return 'its target is an absolute path';
  if (/[*?[]/.test(t)) return 'its target contains a glob character';
  if (!inRepoPath(t)) return 'its target is outside the project';
  return null;
}

// Commands that write although their name is in SAFE.
function writes(words) {
  const w = words[0].value;
  const args = words.slice(1).map((x) => x.value);
  if (w === 'sed') return args.some((a) => a === '--in-place' || a.startsWith('--in-place=') || /^-[a-zA-Z]*i/.test(a) && !a.startsWith('--'));
  if (w === 'sort') return args.some((a) => a === '--output' || a.startsWith('--output=') || /^-[a-zA-Z]*o/.test(a) && !a.startsWith('--'));
  if (w === 'awk') return args.some((a, k) => (a === '-i' && args[k + 1] === 'inplace') || a === '-iinplace');
  return false;
}

// Check one simple command; return a list of messages.
export function checkCommand(c, R) {
  const msgs = [];
  for (const r of c.redirs) {
    if (r.heredoc || r.dup || r.op === '<<<') continue;
    const why = redirectProblem(r.target);
    if (why) msgs.push(`redirect \`${r.fd ?? ''}${r.op} ${r.target.raw}\` prompts: ${why}. Write inside the project with a literal path, or use a script option such as --out`);
  }
  if (!c.words.length) return msgs;
  const words = c.words;
  const text = words.map((w) => w.raw).join(' ');           // what allow rules see (as written)
  const unquoted = words.map((w) => w.value).join(' ');     // `"rm" -rf` is still rm -rf
  const word = words[0].value;
  if (word.startsWith(PH)) return msgs; // the project's own command from flow.config
  if (R.funcs.has(word)) {
    msgs.push(`\`${text}\` calls the shell function ${word} that this block defines. No allow rule can match a function call, so it prompts. Inline it, or ship it as a script with its own rule`);
    return msgs;
  }
  for (const [rule, f] of R.denyM) if (f(text) || f(unquoted)) msgs.push(`\`${text}\` is matched by deny rule ${rule}`);
  const forAllow = [...c.assigns.filter((a) => !STRIPPED_ENV.has(/^\w+/.exec(a.raw)[0])).map((a) => a.raw), text].join(' ');
  if (word === 'cd' && words[1] && !inRepoPath(words[1].value) && !words[1].value.startsWith(PH)) {
    msgs.push(`\`${text}\` prompts: cd leaves the project (or its target is a variable)`);
  }
  if (forAllow === text && !words[0].quoted) {
    if (SAFE.has(word) && !writes(words)) return msgs;
    if (R.acceptEdits && ACCEPT_EDITS.has(word) && words.slice(1).every((w) => w.value.startsWith('-') || inRepoPath(w.value))) return msgs;
  }
  if (!R.allowM.some(([, f]) => f(forAllow))) {
    let why = '';
    if (forAllow !== text) why = ' (Claude Code does not strip that VAR= prefix before allow matching)';
    else if (words[0].quoted) why = ' (the command word is quoted)';
    else if (SAFE.has(word)) why = ' (it writes a file: sed -i / sort -o / awk -i inplace)';
    msgs.push(`\`${[...c.assigns.map((a) => a.raw), text].join(' ')}\` matches no allow rule${why}`);
  }
  return msgs;
}

// Parse and check one shell block. Returns [{line, msg}].
export function checkShell(text, startLine, R, { vars = true, subs = true } = {}) {
  const out = [];
  const ctx = { reads: [], subs: [], errors: [] };
  const { toks } = lex(placeholders(text), ctx, 0, startLine);
  for (const e of ctx.errors) out.push({ line: e.line, msg: `shell parse: ${e.msg}` });
  const info = { funcs: new Set(), sets: new Set(PRESET), cmds: [] };
  collect(toks, info, null);
  for (const s of ctx.subs) {
    collect(s.toks, info, s);
    if (subs) out.push({ line: s.line, msg: `\`${s.raw.length > 60 ? s.raw.slice(0, 57) + '…' : s.raw}\`: a ${s.kind}…) substitution can prompt. Run the inner command as its own Bash call and paste its output literally` });
  }
  const RR = { ...R, funcs: info.funcs };
  for (const c of info.cmds) for (const msg of checkCommand(c, RR)) out.push({ line: c.line, msg });
  if (vars) {
    const reported = new Set();
    for (const r of ctx.reads) {
      if (info.sets.has(r.name) || reported.has(r.name)) continue;
      reported.add(r.name);
      out.push({ line: r.line, msg: `$${r.name} is read in this shell block but never set in it (each Bash call starts a fresh shell)` });
    }
  }
  return out;
}

// ---------------------------------------------------------------- markdown

// A sentence that quotes a span as forbidden or deliberately unapproved.
// The negation must touch the span: "never run `x`", "not `x`", "instead of `x`",
// "`x` is not pre-approved", "`x` (…) is deliberately **not** allowed", "`x` is denied".
const NEG_BEFORE = /(?:\b(?:never|not|no|don't|do not|instead of|rather than|without|avoid|nor|forbidden|denied)\b)[\s*_]*(?:(?:run|running|use|using|call|calling|write|writing|type|typing|a|an|the|bare|plain|plain\s+a)\s+)*[\s*_("“:]*$/i;
const NEG_AFTER = /^[\s*_)"”]*(?:\([^)]*\)[\s,]*)?(?:(?:is|are|would be|stays|remains|was)\s+)?(?:(?:deliberately|explicitly|also|still|intentionally)\s+)?[\s*_]*(?:not\b|never\b|denied\b|forbidden\b|blocked\b)|^[\s*_)"”]*(?:\([^)]*\)[\s,]*)?(?:does|would|will|do)\s+not\s+match/i;

function checkInline(raw, lineNo, R, report) {
  if (/<!--\s*permission:\s*prompts\s*-->/.test(raw)) return;
  for (const m of raw.matchAll(/`([^`]+)`/g)) {
    const span = placeholders(m[1].trim());
    const ctx = { reads: [], subs: [], errors: [] };
    const { toks } = lex(span, ctx, 0, lineNo);
    const info = { funcs: new Set(), sets: new Set(PRESET), cmds: [] };
    collect(toks, info, null);
    // a bare tool mention (`gh`, `gh release`) is not an instruction to run something
    const cmds = info.cmds.filter((c) => c.words.length >= 3 && INLINE_CLI.has(c.words[0].value) && !c.words[0].quoted);
    if (!cmds.length) continue;
    const from = Math.max(raw.lastIndexOf('. ', m.index) + 1, 0);
    let to = raw.indexOf('. ', m.index + m[0].length);
    if (to < 0) to = raw.length;
    if (NEG_BEFORE.test(raw.slice(from, m.index)) || NEG_AFTER.test(raw.slice(m.index + m[0].length, to))) continue;
    for (const c of cmds) for (const msg of checkCommand(c, R)) report(lineNo, `inline ${msg}`);
  }
}

// Check one command file. Returns a list of "file:line: message" strings.
export function checkMarkdown(file, text, { allow, deny, acceptEdits = true }) {
  const findings = [];
  const report = (line, msg) => findings.push(`${file}:${line}: ${msg}`);
  const R = { allowM: matchers(allow), denyM: matchers(deny), acceptEdits, funcs: new Set() };
  const lines = text.split(/\r?\n/);

  // 1. MCP tools, any server.
  lines.forEach((l, i) => {
    for (const [tool] of l.matchAll(/mcp__[A-Za-z0-9_-]+?__[A-Za-z0-9_-]*[A-Za-z0-9]/g)) {
      if (!allow.includes(tool) && !deny.includes(tool)) report(i + 1, `${tool} is not in permissions.allow`);
      if (allow.includes(tool) && deny.includes(tool)) report(i + 1, `${tool} is both allowed and denied`);
    }
  });

  // 2–6. fences and prose
  let fence = null;
  const flush = (f) => {
    const body = f.lines.map((l) => (l.startsWith(f.indent) ? l.slice(f.indent.length) : l.trimStart()));
    if (SHELL_LANGS.has(f.lang)) {
      const src = f.lang === 'console'
        ? body.map((l) => (/^\$ /.test(l) ? l.slice(2) : '')).join('\n')
        : body.join('\n');
      for (const { line, msg } of checkShell(src, f.start + 1, R)) report(line, msg);
    } else if (PS_LANGS.has(f.lang)) {
      report(f.start, `a ${f.lang} block: the example settings have no PowerShell(...) rules, so every command in it prompts. Write it as a bash block`);
    } else if (f.lang === '') {
      const first = body.find((l) => l.trim())?.trim().split(/\s+/)[0];
      if (first && INLINE_CLI.has(first)) report(f.start, `an unlabeled fence starts with \`${first}\`: label it \`\`\`bash so its commands are checked`);
    }
  };
  lines.forEach((raw, i) => {
    if (!fence) {
      const m = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/.exec(raw);
      if (m) { fence = { indent: m[1], ch: m[2][0], len: m[2].length, lang: m[3].toLowerCase(), start: i + 1, lines: [] }; return; }
      checkInline(raw, i + 1, R, report);
      return;
    }
    const close = /^\s*(`{3,}|~{3,})\s*$/.exec(raw);
    if (close && close[1][0] === fence.ch && close[1].length >= fence.len) { flush(fence); fence = null; return; }
    fence.lines.push(raw);
  });
  if (fence) { report(fence.start, 'code fence is never closed'); flush(fence); }
  return findings;
}

// ---------------------------------------------------------------- main

export function loadRules(root) {
  const settings = JSON.parse(readFileSync(join(root, 'templates/settings.example.json'), 'utf8'));
  const { allow, deny, defaultMode } = settings.permissions;
  // Opt-in commands whose rules live in APPLY.md instead of the base example
  // (verify-deploy needs Dokploy and curl only when DEPLOY_VERIFY is set).
  const applyRules = { allow: [], deny: [] };
  const applyPath = join(root, 'APPLY.md');
  if (existsSync(applyPath)) {
    for (const [, body] of readFileSync(applyPath, 'utf8').matchAll(/```json\r?\n([\s\S]*?)```/g)) {
      if (!/"(allow|deny)"\s*:/.test(body)) continue;
      const parsed = JSON.parse(`{${body}}`);
      applyRules.allow.push(...(parsed.allow ?? []));
      applyRules.deny.push(...(parsed.deny ?? []));
    }
  }
  return { allow, deny, acceptEdits: defaultMode === 'acceptEdits', optIn: { 'verify-deploy.md': applyRules } };
}

function main(root) {
  const rules = loadRules(root);
  const pluginsDir = join(root, 'plugins');
  const files = [];
  for (const p of existsSync(pluginsDir) ? readdirSync(pluginsDir) : []) {
    const dir = join(pluginsDir, p, 'commands');
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) if (f.endsWith('.md')) files.push({ name: `${p}/${f}`, base: f, path: join(dir, f) });
  }
  if (!files.length) {
    console.log(`No command files found under ${pluginsDir}/*/commands/. Nothing was checked, which is a failure.`);
    process.exit(1);
  }
  const findings = [];
  for (const f of files) {
    const extra = rules.optIn[f.base] ?? { allow: [], deny: [] };
    findings.push(...checkMarkdown(f.name, readFileSync(f.path, 'utf8'), {
      allow: [...rules.allow, ...extra.allow],
      deny: [...rules.deny, ...extra.deny],
      acceptEdits: rules.acceptEdits,
    }));
  }
  if (findings.length) {
    console.log(findings.join('\n'));
    console.log(`\n${findings.length} finding(s).`);
    process.exit(1);
  }
  console.log(`OK: ${files.length} command files match templates/settings.example.json.`);
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === resolve(self).toLowerCase()) {
  main(process.argv[2] ? resolve(process.argv[2]) : join(dirname(self), '..'));
}
