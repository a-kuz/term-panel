// Живые claude из реестра ~/.claude/sessions/<pid>.json: id разговора, папка, tmux-панель, статус.
import fs from "node:fs";
import path from "node:path";
import { REGISTRY_DIR } from "./config.js";
import { state } from "./state.js";
import { findSession } from "./history.js";

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function readRegistry(pid) {
  let s;
  try { s = JSON.parse(fs.readFileSync(path.join(REGISTRY_DIR, `${pid}.json`), "utf8")); } catch { return null; }
  if (!pidAlive(s.pid) || !s.tmux || !s.sessionId) return null;
  const [tmuxSession, rest = ""] = s.tmux.split(":");
  return { ...s, tmuxSession, pane: rest.split(".")[1] || null };
}

// Сессии в tmux, кроме собственных cc-* бота и уже подключённых к темам.
export function liveClaudes() {
  const bound = new Set(Object.values(state.topics).filter((t) => t.running).map((t) => t.tmux));
  const out = [];
  for (const f of fs.readdirSync(REGISTRY_DIR)) {
    const m = f.match(/^(\d+)\.json$/);
    const s = m && readRegistry(m[1]);
    if (!s || bound.has(s.tmuxSession) || s.tmuxSession.startsWith("cc-")) continue;
    const meta = findSession(s.sessionId);
    out.push({ ...s, title: meta?.title || s.name || path.basename(s.cwd) });
  }
  return out;
}
