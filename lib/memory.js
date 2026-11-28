// How full is a worker's background conversation? Read straight from the CLI's own transcript:
//   Claude Code: ~/.claude/projects/<dir>/<session>.jsonl — last assistant message's usage,
//                and "compact_boundary" markers for auto-compactions.
//   Codex:       ~/.codex/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl — last token_count event
//                (context used + model_context_window), and "compacted" items.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const where = new Map(); // session id -> transcript path
const cache = new Map(); // transcript path -> { mtime, size, stats }

function findTranscript(type, id) {
  if (!id || (type !== 'claude' && type !== 'codex')) return null; // agy keeps its conversations in a database
  const known = where.get(id);
  if (known && fs.existsSync(known)) return known;
  let found = null;
  try {
    if (type === 'claude') {
      const base = path.join(CLAUDE_HOME, 'projects');
      for (const d of fs.readdirSync(base)) {
        const f = path.join(base, d, `${id}.jsonl`);
        if (fs.existsSync(f)) { found = f; break; }
      }
    } else {
      const walk = (dir, depth) => { // newest folders first: sessions/2026/11/13/…
        for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => b.name.localeCompare(a.name))) {
          const p = path.join(dir, e.name);
          if (e.isDirectory() && depth < 3) { const r = walk(p, depth + 1); if (r) return r; }
          else if (e.isFile() && e.name.endsWith(`${id}.jsonl`)) return p;
        }
        return null;
      };
      found = walk(path.join(CODEX_HOME, 'sessions'), 0);
    }
  } catch { /* CLI not installed or folder missing */ }
  if (found) where.set(id, found);
  return found;
}

// → { used, window, compactions } or null when the transcript can't be found
export function contextStats(type, id) {
  const f = findTranscript(type, id);
  if (!f) return null;
  const st = fs.statSync(f);
  const hit = cache.get(f);
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.stats;
  const text = fs.readFileSync(f, 'utf8');
  const lines = text.split(/\r?\n/);
  let used = null, window = null, compactions = 0;
  if (type === 'claude') {
    compactions = (text.match(/"subtype":"compact_boundary"/g) || []).length;
    for (let i = lines.length - 1; i >= 0 && used === null; i--) {
      if (!lines[i].includes('"usage"') || !lines[i].includes('"assistant"')) continue;
      try {
        const u = JSON.parse(lines[i]).message?.usage;
        if (u) used = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      } catch { /* partial line */ }
    }
  } else {
    compactions = (text.match(/"type":"compacted"/g) || []).length;
    for (let i = lines.length - 1; i >= 0 && used === null; i--) {
      if (!lines[i].includes('"token_count"')) continue;
      try {
        const info = JSON.parse(lines[i]).payload?.info;
        if (info?.last_token_usage) { used = info.last_token_usage.input_tokens; window = info.model_context_window || null; }
      } catch { /* partial line */ }
    }
  }
  const stats = { used, window, compactions };
  cache.set(f, { mtime: st.mtimeMs, size: st.size, stats });
  return stats;
}

export const fmtTokens = (n) => (n == null ? '?' : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
