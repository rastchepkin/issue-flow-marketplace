#!/usr/bin/env node
// issue-flow trace report: what was called, by which agent, when, and for how long.
// Installed as .issue-flow/trace-report.mjs in the project (APPLY.md Phase 5). Read-only: it only reads files.
//
//   node .issue-flow/trace-report.mjs <trace.jsonl | transcript-session-dir> [--batch <batch log>] [--top <n>] [--issue <N>] [--idle-min <m>]
//
// Two inputs, one report:
//   - a trace file written by .issue-flow/trace-hook.mjs (the hooks in .claude/settings.json): the stable source;
//   - a Claude Code session directory (~/.claude/projects/<project>/<session-id>/, next to <session-id>.jsonl),
//     to analyse runs from before the hooks existed. That transcript format is internal to Claude Code and may
//     change between versions: best effort, for ad-hoc analysis only. There a call's time starts when the model
//     began writing it, so a long Write or Bash input counts its generation too; the hook trace's dur_ms is exact.
// The report: the agent tree with each agent's time split into tools / its own model turns / waiting for its
// sub-agents, the slowest calls, the same command run again on unchanged code, and the batch log's tasks.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const input = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!input || !existsSync(input)) {
  console.error('usage: node trace-report.mjs <trace.jsonl | transcript-session-dir> [--batch <file>] [--top <n>] [--issue <N>]');
  process.exit(2);
}
const TOP = Number(opt('--top', 15));
const IDLE_MS = Number(opt('--idle-min', 10)) * 60000;
const ISSUE = opt('--issue');

const readJsonl = (f) =>
  readFileSync(f, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });

// ---------- normalized model ----------
// agents: id -> {id, parent, type, desc, model, start, end}
// calls:  {agent, tool, label, start, dur, ok, mutates, childId}
const agents = new Map();
const calls = [];
const agent = (id) => {
  if (!agents.has(id)) agents.set(id, { id, parent: null, type: '', desc: '', model: '', start: Infinity, end: -Infinity, points: [] });
  return agents.get(id);
};
const touch = (a, t) => {
  if (!Number.isFinite(t)) return;
  a.points.push(t);
  a.start = Math.min(a.start, t);
  a.end = Math.max(a.end, t);
};

function labelOf(tool, inp = {}) {
  if (tool === 'Bash' || tool === 'PowerShell') return String(inp.command ?? '').replace(/\s+/g, ' ');
  if (tool === 'Agent' || tool === 'Task') return `${inp.description ?? ''}`;
  if (tool.startsWith('mcp__')) return `${tool.split('__').slice(1).join(':')} ${inp.method ?? ''}`.trim();
  return String(inp.file_path ?? inp.path ?? inp.pattern ?? inp.query ?? '');
}

// a call that changes the code: the next identical command does not repeat work
const MUTATING_BASH = /\bgit\s+(commit|cherry-pick|rebase|merge|checkout|switch|pull|reset|restore|apply|am)\b|\bsed\s+-i\b|(^|[^>])>\s*[^&\s]|\bnpm\s+(ci|install|i)\b|\buv\s+(sync|add)\b/;
const mutates = (tool, label) =>
  ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool) || ((tool === 'Bash' || tool === 'PowerShell') && MUTATING_BASH.test(label));

// ---------- adapter 1: hook trace ----------
function fromTrace(file) {
  const ev = readJsonl(file);
  const lastAgentCall = new Map(); // agent -> [{t, desc, type, model}] of Agent/Task calls, newest last
  for (const e of ev) {
    const t = Date.parse(e.ts);
    const id = e.agent_id || 'main';
    const a = agent(id);
    if (id === 'main') a.desc ||= 'main session';
    if (e.ev === 'SubagentStart') {
      a.type = e.agent_type || a.type;
      touch(a, t);
      // parent: the agent whose latest Agent/Task call came last before this start
      let best = null;
      for (const [pid, list] of lastAgentCall) {
        const c = list.findLast((x) => x.t <= t + 2000 && !x.used);
        if (c && (!best || c.t > best.c.t)) best = { pid, c };
      }
      if (best) {
        best.c.used = true;
        a.parent = best.pid;
        a.desc ||= best.c.desc;
        a.model ||= best.c.model;
      } else if (id !== 'main') a.parent = 'main';
      continue;
    }
    if (e.ev === 'SubagentStop') {
      a.type ||= e.agent_type || '';
      touch(a, t);
      continue;
    }
    if (e.ev !== 'PostToolUse' && e.ev !== 'PostToolUseFailure') continue;
    const dur = Number(e.dur_ms ?? 0);
    const start = t - dur;
    touch(a, start);
    touch(a, t);
    const label = e.label ?? '';
    calls.push({ agent: id, tool: e.tool, label, start, dur, ok: e.ev === 'PostToolUse' && e.ok !== false, mutates: mutates(e.tool, label) });
    if (e.tool === 'Agent' || e.tool === 'Task') {
      if (!lastAgentCall.has(id)) lastAgentCall.set(id, []);
      lastAgentCall.get(id).push({ t: start, desc: e.description || label, type: e.subagent_type, model: e.model });
    }
  }
}

// ---------- adapter 2: Claude Code transcripts (internal format, best effort) ----------
function fromTranscripts(dir) {
  const files = [];
  const main = dir.replace(/[\\/]+$/, '') + '.jsonl';
  if (existsSync(main)) files.push(['main', main, null]);
  const sub = join(dir, 'subagents');
  if (existsSync(sub)) {
    for (const f of readdirSync(sub)) {
      const m = f.match(/^agent-(.+)\.jsonl$/);
      if (!m) continue;
      const metaFile = join(sub, `agent-${m[1]}.meta.json`);
      const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : {};
      files.push([m[1], join(sub, f), meta]);
    }
  }
  const toolUseOwner = new Map(); // tool_use id -> agent id
  for (const [id, file, meta] of files) {
    const a = agent(id);
    if (meta) {
      a.type = meta.agentType ?? '';
      a.desc = meta.description ?? '';
      a.model = meta.model ?? '';
      a.toolUseId = meta.toolUseId;
    } else a.desc = 'main session';
    const open = new Map();
    for (const e of readJsonl(file)) {
      const t = e.timestamp ? Date.parse(e.timestamp) : NaN;
      touch(a, t);
      const content = e.message?.content;
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (b?.type === 'tool_use') {
          open.set(b.id, { t, tool: b.name, inp: b.input ?? {} });
          toolUseOwner.set(b.id, id);
        } else if (b?.type === 'tool_result' && open.has(b.tool_use_id)) {
          const u = open.get(b.tool_use_id);
          open.delete(b.tool_use_id);
          if (!Number.isFinite(u.t) || !Number.isFinite(t)) continue;
          const label = labelOf(u.tool, u.inp);
          calls.push({ agent: id, tool: u.tool, label, start: u.t, dur: t - u.t, ok: !b.is_error, mutates: mutates(u.tool, label), toolUseId: b.tool_use_id });
        }
      }
    }
  }
  for (const a of agents.values()) if (a.toolUseId) a.parent = toolUseOwner.get(a.toolUseId) ?? 'main';
}

if (statSync(input).isDirectory()) fromTranscripts(input);
else fromTrace(input);

// ---------- analysis ----------
const kids = new Map();
for (const a of agents.values()) {
  if (!Number.isFinite(a.start)) continue;
  if (a.parent) {
    if (!kids.has(a.parent)) kids.set(a.parent, []);
    kids.get(a.parent).push(a);
  }
}
const union = (iv) => {
  const s = iv.filter(([x, y]) => y > x).sort((p, q) => p[0] - q[0]);
  let tot = 0, cs = -Infinity, ce = -Infinity;
  for (const [x, y] of s) {
    if (x > ce) {
      if (ce > cs) tot += ce - cs;
      cs = x;
      ce = y;
    } else ce = Math.max(ce, y);
  }
  if (ce > cs) tot += ce - cs;
  return tot;
};
const callsOf = new Map();
for (const c of calls) {
  if (!callsOf.has(c.agent)) callsOf.set(c.agent, []);
  callsOf.get(c.agent).push(c);
}
function split(a) {
  const own = (callsOf.get(a.id) ?? []).filter((c) => c.tool !== 'Agent' && c.tool !== 'Task');
  const span = a.end - a.start;
  const tools = union(own.map((c) => [c.start, c.start + c.dur]));
  const ch = kids.get(a.id) ?? [];
  const busy = [...own.map((c) => [c.start, c.start + c.dur]), ...ch.map((k) => [k.start, k.end])];
  const wait = Math.max(0, union(busy) - tools);
  // idle: a pause of more than IDLE_MS with no activity of its own, no tool call and no sub-agent running
  // (waiting for a person, a session that slept until a continuation)
  const pts = [...new Set(a.points)].sort((p, q) => p - q);
  let idle = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = [pts[i - 1], pts[i]];
    if (y - x <= IDLE_MS) continue;
    const covered = union(busy.map(([s, e]) => [Math.max(s, x), Math.min(e, y)]));
    if (y - x - covered > IDLE_MS) idle += y - x - covered;
  }
  return { span, tools, wait, idle, model: Math.max(0, span - tools - wait - idle), n: own.length };
}
const m = (ms) => (ms / 60000).toFixed(1).padStart(6);
const issueOf = (a) => {
  for (let x = a; x; x = agents.get(x.parent)) {
    const k = String(x.desc).match(/#?\b(\d{1,6})\b/);
    if (k && /issue|#|PR/i.test(x.desc)) return k[1];
  }
  return null;
};

const roots = [...agents.values()].filter((a) => Number.isFinite(a.start) && (!a.parent || !agents.has(a.parent)));
const shown = (a) => !ISSUE || issueOf(a) === ISSUE || a.id === 'main';
const all = [...agents.values()].filter((a) => Number.isFinite(a.start));
const t0 = Math.min(...all.map((a) => a.start));
const t1 = Math.max(...all.map((a) => a.end));
console.log(`# Trace report — ${basename(input)}`);
console.log(`span ${new Date(t0).toISOString()} → ${new Date(t1).toISOString()} (${(Math.round((t1 - t0) / 600) / 100).toFixed(2)} min wall), ${all.length} agents, ${calls.length} tool calls`);
console.log('\n## Agent tree — minutes: span | tools | own model turns | waiting for sub-agents | idle or background | tool calls | start (UTC)');
console.log('(idle or background: a pause over --idle-min with nothing of its own running: a person answering, a session asleep until a continuation, or a run_in_background command it waited on)');
const walk = (a, depth) => {
  if (shown(a)) {
    const s = split(a);
    const name = `${'  '.repeat(depth)}${a.desc || a.id}${a.model ? ` [${a.model}]` : ''}`;
    console.log(`${name.slice(0, 60).padEnd(60)} ${m(s.span)} |${m(s.tools)} |${m(s.model)} |${m(s.wait)} |${m(s.idle)} | ${String(s.n).padStart(4)}  ${new Date(a.start).toISOString().slice(11, 16)}`);
  }
  for (const k of (kids.get(a.id) ?? []).sort((p, q) => p.start - q.start)) walk(k, depth + 1);
};
for (const r of roots.sort((p, q) => p.start - q.start)) walk(r, 0);

const own = calls.filter((c) => c.tool !== 'Agent' && c.tool !== 'Task' && shown(agents.get(c.agent)));
console.log(`\n## Slowest calls (top ${TOP})`);
for (const c of [...own].sort((p, q) => q.dur - p.dur).slice(0, TOP)) {
  const who = agents.get(c.agent)?.desc || c.agent;
  console.log(`${m(c.dur)} min  ${new Date(c.start).toISOString().slice(11, 16)}  ${who.slice(0, 26).padEnd(26)}  ${c.tool === 'Bash' ? '' : c.tool + ' '}${c.label.replace(/^cd \S+ && /, '').slice(0, 90)}${c.ok ? '' : '  [failed]'}`);
}

console.log('\n## Time by tool');
const byTool = new Map();
for (const c of own) {
  const k = c.tool === 'Bash' ? `Bash: ${(c.label.replace(/^cd \S+ && /, '').match(/^\S+(\s+\S+)?/) ?? [''])[0]}` : c.tool;
  const v = byTool.get(k) ?? [0, 0];
  byTool.set(k, [v[0] + 1, v[1] + c.dur]);
}
for (const [k, [n, d]] of [...byTool].sort((p, q) => q[1][1] - p[1][1]).slice(0, TOP)) console.log(`${m(d)} min  ${String(n).padStart(4)}×  ${k}`);

// the same command again, in the same agent, with no code change in between
console.log('\n## Repeated on unchanged code (same agent, same command, no edit/commit/checkout between)');
let wasted = 0;
const reps = [];
for (const [id, list] of callsOf) {
  if (!shown(agents.get(id))) continue;
  const seen = new Map();
  for (const c of [...list].sort((p, q) => p.start - q.start)) {
    if (c.mutates) {
      seen.clear();
      continue;
    }
    if (c.tool !== 'Bash' && c.tool !== 'PowerShell') continue;
    const key = c.label.replace(/^cd \S+ && /, '').trim();
    if (key.length < 8 || c.dur < 20000) {
      seen.set(key, c);
      continue;
    }
    if (seen.has(key) && seen.get(key).ok) {
      reps.push({ who: agents.get(id)?.desc || id, c, prev: seen.get(key) });
      wasted += c.dur;
    }
    seen.set(key, c);
  }
}
for (const r of reps.sort((p, q) => q.c.dur - p.c.dur).slice(0, TOP))
  console.log(`${m(r.c.dur)} min  ${r.who.slice(0, 26).padEnd(26)}  ${r.c.label.replace(/^cd \S+ && /, '').slice(0, 90)}  (again after ${((r.c.start - r.prev.start) / 60000).toFixed(0)} min)`);
console.log(reps.length ? `total: ${reps.length} repeats, ${m(wasted).trim()} min. Heuristic: a repeat after a failed run or a flaky retry is expected; read before cutting.` : 'none found');

const batch = opt('--batch');
if (batch && existsSync(batch)) {
  console.log(`\n## Batch log — ${basename(batch)}`);
  for (const e of readJsonl(batch)) {
    if (e.event === 'task_end' && (!ISSUE || String(e.issue) === ISSUE))
      console.log(`#${e.issue} ${String(e.kind).padEnd(12)} ${String(e.status).padEnd(12)} ${m((e.duration_s ?? 0) * 1000)} min  ${e.step ? `step ${e.step} ` : ''}${e.reason ?? ''}`.trimEnd());
    if (e.event === 'regress') console.log(`regress ${m((e.duration_s ?? 0) * 1000)} min  ${e.passed}/${e.total}`);
  }
}
