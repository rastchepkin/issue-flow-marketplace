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
// sub-agents, the slowest calls, the same command run again on unchanged code, token use and its cost weight
// per agent, model and issue, and the batch log's tasks.
//
// Names, parents and tokens come from the session's transcripts (~/.claude/projects/<project>/<session-id>/):
// each sub-agent's agent-<id>.meta.json names its description, model and parent, and every model turn in the
// transcripts carries its token usage. For a trace file the session directory is found from the trace's
// SubagentStop lines; --transcripts <dir> overrides it. Without transcripts the report falls back to matching
// sub-agent starts to Agent calls by time, which can mislabel agents started close together, and shows no tokens.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const input = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!input || !existsSync(input)) {
  console.error('usage: node trace-report.mjs <trace.jsonl | transcript-session-dir> [--batch <file>] [--transcripts <session dir>] [--top <n>] [--issue <N>] [--idle-min <m>]');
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
let sessionDir = opt('--transcripts') ?? null;
function fromTrace(file) {
  const ev = readJsonl(file);
  const session = ev.find((e) => e.session)?.session;
  if (!sessionDir && session) {
    // no SubagentStop with a transcript path: look for the session in every project directory
    const root = join(homedir(), '.claude', 'projects');
    if (existsSync(root)) for (const p of readdirSync(root)) if (existsSync(join(root, p, `${session}.jsonl`))) sessionDir = join(root, p, session);
  }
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
      a.stopOnly = !Number.isFinite(a.start);
      touch(a, t);
      if (e.transcript && !sessionDir) sessionDir = dirname(dirname(e.transcript));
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

// ---------- names, parents and tokens from the session's transcripts ----------
// USD per million tokens, API list prices (claude-api reference, cached 2026-11): input, output, cache write 5m,
// cache write 1h, cache read. A subscription is billed differently: read the dollars as a weight that makes
// tokens of different models and kinds comparable. A model missing here shows its tokens without a price.
const PRICES = {
  'claude-fable-5-2': [8, 40, 10, 16, 0.2],
  'claude-opus-5-5': [4, 20, 5, 8, 0.2],
  'claude-sonnet-5-5': [2, 10, 2.5, 4, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.125, 0.2, 0.01],
};
// a cache write this big after a pause longer than the 5-minute cache lifetime is the agent's whole context
// written again: the price of a long foreground wait (a CI watch, a test run) between two of its turns
const COLD_MS = 5 * 60000;
const COLD_MIN_TOKENS = 10000;
const tokens = new Map(); // agent id -> usage summary
function readUsage(id, file) {
  const seen = new Set();
  const s = { turns: 0, in: 0, cw: 0, cr: 0, out: 0, cost: 0, unpriced: 0, cold: 0, coldCw: 0, coldCost: 0, models: new Map() };
  let prev = null;
  for (const e of readJsonl(file)) {
    const msg = e.message;
    const u = msg?.usage;
    if (!u || msg.role !== 'assistant') continue;
    // one API response is written as several lines (one per content block), each with the same usage
    const key = msg.id ?? e.requestId ?? e.uuid;
    if (seen.has(key)) continue;
    seen.add(key);
    const t = Date.parse(e.timestamp);
    const cw = u.cache_creation_input_tokens ?? 0;
    const cw1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const [inp, out, cr] = [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0];
    if (!inp && !out && !cw && !cr) continue;
    s.turns++;
    s.in += inp;
    s.cw += cw;
    s.cr += cr;
    s.out += out;
    s.models.set(msg.model, (s.models.get(msg.model) ?? 0) + 1);
    const p = PRICES[msg.model];
    if (p) s.cost += (inp * p[0] + out * p[1] + (cw - cw1h) * p[2] + cw1h * p[3] + cr * p[4]) / 1e6;
    else s.unpriced += inp + out + cw + cr;
    if (prev !== null && Number.isFinite(t) && t - prev > COLD_MS && cw >= COLD_MIN_TOKENS) {
      s.cold++;
      s.coldCw += cw;
      if (p) s.coldCost += (cw * (p[2] - p[4])) / 1e6;
    }
    if (Number.isFinite(t)) prev = t;
  }
  tokens.set(id, s);
}
function fromSession(dir) {
  if (!dir) return;
  dir = dir.replace(/[\\/]+$/, '');
  if (existsSync(`${dir}.jsonl`)) readUsage('main', `${dir}.jsonl`);
  const sub = join(dir, 'subagents');
  if (!existsSync(sub)) return;
  for (const f of readdirSync(sub)) {
    const m = f.match(/^agent-(.+)\.jsonl$/);
    if (!m || !agents.has(m[1])) continue;
    const a = agents.get(m[1]);
    readUsage(m[1], join(sub, f));
    const metaFile = join(sub, `agent-${m[1]}.meta.json`);
    if (!existsSync(metaFile)) continue;
    try {
      const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
      a.desc = meta.description || a.desc;
      a.model = meta.model || a.model;
      a.type = meta.agentType || a.type;
      a.parent = meta.parentAgentId && agents.has(meta.parentAgentId) ? meta.parentAgentId : 'main';
    } catch {
      // a broken meta file keeps the time-matched name
    }
  }
}

if (statSync(input).isDirectory()) {
  fromTranscripts(input);
  sessionDir = input;
} else fromTrace(input);
fromSession(sessionDir);
// a SubagentStop with no start, no call and no transcript (an internal helper of the harness): not an agent of the run
for (const [id, a] of agents) if (a.stopOnly && !calls.some((c) => c.agent === id) && !tokens.has(id)) agents.delete(id);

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

// ---------- tokens ----------
const k = (n) => `${(n / 1000).toFixed(0)}k`.padStart(7);
const usd = (s) => (s.cost ? `$${s.cost.toFixed(2)}` : '').padStart(8) + (s.unpriced ? '+?' : '  ');
const sum = (list) =>
  list.reduce(
    (t, s) => {
      for (const f of ['turns', 'in', 'cw', 'cr', 'out', 'cost', 'unpriced', 'cold', 'coldCw', 'coldCost']) t[f] += s[f];
      return t;
    },
    { turns: 0, in: 0, cw: 0, cr: 0, out: 0, cost: 0, unpriced: 0, cold: 0, coldCw: 0, coldCost: 0 },
  );
const row = (name, s) =>
  console.log(`${name.slice(0, 44).padEnd(44)} ${String(s.turns).padStart(5)} ${k(s.in + s.cw)} ${k(s.cr)} ${k(s.out)} ${usd(s)} ${s.cold ? `${String(s.cold).padStart(3)} cold, ${k(s.coldCw).trim()} rewritten` : ''}`);
const head = (title) => console.log(`\n## ${title}\n${''.padEnd(44)} turns  in+cw   read    out    ≈ USD   cold turns (cache rewritten after a pause > 5 min)`);
const tokenAgents = [...tokens].filter(([id]) => agents.has(id) && shown(agents.get(id)));
if (!tokenAgents.length) {
  console.log(`\n## Tokens\nno transcripts found${sessionDir ? ` in ${sessionDir}` : ''}: pass --transcripts <~/.claude/projects/<project>/<session-id>>`);
} else {
  const total = sum(tokenAgents.map(([, s]) => s));
  head(`Tokens by agent (top ${TOP} by cost weight; in+cw = fresh input and cache writes, read = cache reads)`);
  for (const [id, s] of [...tokenAgents].sort((p, q) => q[1].cost - p[1].cost).slice(0, TOP)) {
    const a = agents.get(id);
    const model = [...s.models.keys()].map((x) => String(x).replace(/^claude-/, '')).join(',');
    row(`${a.desc || id} [${model}]`, s);
  }
  const group = (title, keyOf) => {
    const g = new Map();
    for (const [id, s] of tokenAgents) {
      const key = keyOf(agents.get(id), s);
      if (!g.has(key)) g.set(key, []);
      g.get(key).push(s);
    }
    head(title);
    for (const [key, list] of [...g].map(([x, l]) => [x, sum(l)]).sort((p, q) => q[1].cost - p[1].cost)) row(`${key}`, list);
  };
  // the same kind of agent across issues: "Spec tests author #157" and "#159" are one role
  group('Tokens by role (agent description with numbers taken out)', (a) => (a.id === 'main' ? 'main session' : String(a.desc || 'unnamed').replace(/#?\d+/g, 'N').replace(/\s+/g, ' ')));
  group('Tokens by model', (a, s) => [...s.models.keys()].join(','));
  if (!ISSUE) group('Tokens by issue (from the agent tree)', (a) => (issueOf(a) ? `#${issueOf(a)}` : a.id === 'main' ? 'main session' : 'no issue'));
  console.log(`\ntotal: ${total.turns} model turns, ${k(total.in + total.cw).trim()} fresh input and cache writes, ${k(total.cr).trim()} cache reads, ${k(total.out).trim()} output${total.cost ? `, ≈ $${total.cost.toFixed(2)} at API list prices` : ''}`);
  if (total.cold)
    console.log(`cold turns: ${total.cold}, ${k(total.coldCw).trim()} tokens written to the cache again after a pause > 5 min${total.coldCost ? ` (≈ $${total.coldCost.toFixed(2)} over reading them)` : ''}. A long foreground wait (CI watch, a full test run) lets the cache expire.`);
}

const batch = opt('--batch');
if (batch && existsSync(batch)) {
  console.log(`\n## Batch log — ${basename(batch)}`);
  const started = new Map(); // issue -> task_start ts
  for (const e of readJsonl(batch)) {
    if (e.event === 'task_start') started.set(String(e.issue), Date.parse(e.ts));
    if (e.event === 'task_end' && (!ISSUE || String(e.issue) === ISSUE)) {
      // a task_end without duration_s (an orchestrator that dropped the field): measure it from its task_start
      const from = started.get(String(e.issue));
      const dur = e.duration_s ?? (Number.isFinite(from) ? (Date.parse(e.ts) - from) / 1000 : null);
      const note = e.duration_s == null && dur != null ? ' (from ts)' : '';
      console.log(`#${e.issue} ${String(e.kind ?? '—').padEnd(12)} ${String(e.status).padEnd(12)} ${dur == null ? '     ?' : m(dur * 1000)} min${note}  ${e.step ? `step ${e.step} ` : ''}${e.reason ?? ''}${e.timings_invalid ? `  [timings: ${e.timings_invalid}]` : ''}`.trimEnd());
    }
    if (e.event === 'spec_phase') console.log(`spec phase ${JSON.stringify(e.group)}  ${e.duration_s ? `${m(e.duration_s * 1000)} min` : ''}  authors: ${(e.authors ?? []).map((a) => `#${a.issue} ${m((a.author_s ?? 0) * 1000).trim()}m`).join(', ')}`);
    if (e.event === 'merge_driver') console.log(`#${e.issue} merge driver  ${String(e.outcome).padEnd(12)} ${m((e.wait_s ?? 0) * 1000)} min  PR ${e.pr}`);
    if (e.event === 'regress') console.log(`regress ${m((e.duration_s ?? 0) * 1000)} min  ${e.passed}/${e.total}`);
  }
}
