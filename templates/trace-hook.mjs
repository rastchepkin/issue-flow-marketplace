#!/usr/bin/env node
// issue-flow trace hook: one JSONL line per tool call, sub-agent start and stop, written by Claude Code itself
// (not by the model), also for calls made inside sub-agents. Installed as .issue-flow/trace-hook.mjs and
// registered in .claude/settings.json (APPLY.md Phase 5) for PostToolUse, PostToolUseFailure, SubagentStart and
// SubagentStop, as an async command hook, so it never slows a tool call.
//
// Output: <project>/.issue-flow/logs/trace-<session_id>.jsonl (gitignored). Read it with .issue-flow/trace-report.mjs.
// Written per line: time, event, session, agent id and type, tool, a short command or path label, duration, ok.
// Never written: tool output, file contents, issue text, env values. Labels are cut to 160 characters and
// anything that looks like a secret is masked. A hook must never break the session: every error is swallowed.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const MAX = 160;
const mask = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    // NAME=value where the name looks secret
    .replace(/\b([A-Z0-9_]*(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|AUTH)[A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/gi, '$1=***')
    // bearer / basic auth headers
    .replace(/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+\/=-]{12,}/gi, '$1 ***')
    // well-known token shapes, then any long opaque string
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g, '***')
    .replace(/\b[A-Za-z0-9+\/_-]{40,}={0,2}/g, (m) => (/^[0-9a-f]{40}$/.test(m) ? m : '***'))
    .slice(0, MAX);

function label(tool, inp = {}) {
  if (tool === 'Bash' || tool === 'PowerShell') return mask(inp.command);
  if (tool === 'Agent' || tool === 'Task') return mask(inp.description);
  if (String(tool).startsWith('mcp__')) return mask(inp.method ?? '');
  return mask(inp.file_path ?? inp.path ?? inp.pattern ?? inp.url ?? '');
}

try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const e = JSON.parse(raw);
  const dir = join(process.env.CLAUDE_PROJECT_DIR || e.cwd || '.', '.issue-flow', 'logs');
  mkdirSync(dir, { recursive: true });
  const ev = e.hook_event_name;
  const line = { ts: new Date().toISOString(), ev, session: e.session_id, agent_id: e.agent_id ?? null, agent_type: e.agent_type ?? null };
  if (ev === 'PostToolUse' || ev === 'PostToolUseFailure') {
    const inp = e.tool_input ?? {};
    Object.assign(line, { tool: e.tool_name, tool_use_id: e.tool_use_id, label: label(e.tool_name, inp), dur_ms: e.duration_ms ?? null, ok: ev === 'PostToolUse' });
    if (ev === 'PostToolUseFailure') line.error = mask(e.error).slice(0, 120);
    if (e.tool_name === 'Agent' || e.tool_name === 'Task')
      Object.assign(line, { description: mask(inp.description), subagent_type: inp.subagent_type ?? null, model: inp.model ?? null, background: inp.run_in_background ?? null });
    if (e.tool_name === 'Bash' && inp.run_in_background) line.background = true;
  } else if (ev === 'SubagentStop') {
    line.transcript = e.agent_transcript_path ?? null;
  } else if (ev !== 'SubagentStart') {
    process.exit(0);
  }
  appendFileSync(join(dir, `trace-${String(e.session_id ?? 'unknown').replace(/[^A-Za-z0-9-]/g, '')}.jsonl`), JSON.stringify(line) + '\n');
} catch {
  // never break the session over a log line
}
process.exit(0);
