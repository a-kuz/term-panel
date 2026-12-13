// Живые claude из реестра ~/.claude/sessions/<pid>.json: id разговора, папка, tmux-панель, статус.
import fs from "node:fs";
import path from "node:path";
import { REGISTRY_DIR } from "../config.ts";
import { findSession } from "./history.ts";
import { conversations } from "./store.ts";

interface RegistryEntry {
  pid: number;
  sessionId: string;
  cwd: string;
  tmux?: string;
  status?: string;
  name?: string;
}

export interface RunningClaude {
  pid: number;
  sessionId: string;
  cwd: string;
  status: string | null;
  tmuxSession: string;
  pane: string | null;
  title: string;
  transcript: string | null;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Запись живого claude, запущенного в tmux.
export function registryEntry(pid: number): RegistryEntry | null {
  let s: RegistryEntry;
  try {
    s = JSON.parse(fs.readFileSync(path.join(REGISTRY_DIR, `${pid}.json`), "utf8"));
  } catch {
    return null;
  }
  return pidAlive(s.pid) && s.tmux && s.sessionId ? s : null;
}

export function runningClaude(pid: number): RunningClaude | null {
  const s = registryEntry(pid);
  if (!s?.tmux) return null;
  const [tmuxSession, rest = ""] = s.tmux.split(":");
  const meta = findSession(s.sessionId);
  return {
    pid: s.pid,
    sessionId: s.sessionId,
    cwd: s.cwd,
    status: s.status ?? null,
    tmuxSession,
    pane: rest.split(".")[1] || null,
    title: meta?.title || s.name || path.basename(s.cwd),
    transcript: meta?.file ?? null,
  };
}

// claude в tmux, кроме сессий самого бота и уже подключённых к разговорам.
export function runningClaudes(): RunningClaude[] {
  const taken = new Set(Object.values(conversations).flatMap((c) => [c.tmux, ...(c.running && c.attached ? [c.attached.tmux] : [])]));
  const out: RunningClaude[] = [];
  if (!fs.existsSync(REGISTRY_DIR)) return out;
  for (const f of fs.readdirSync(REGISTRY_DIR)) {
    const m = f.match(/^(\d+)\.json$/);
    const s = m && runningClaude(Number(m[1]));
    if (s && !taken.has(s.tmuxSession)) out.push(s);
  }
  return out;
}

// id разговоров claude, которые сейчас работают над ходом.
export function busySessions(): Set<string> {
  const out = new Set<string>();
  if (!fs.existsSync(REGISTRY_DIR)) return out;
  for (const f of fs.readdirSync(REGISTRY_DIR)) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const s: RegistryEntry = JSON.parse(fs.readFileSync(path.join(REGISTRY_DIR, f), "utf8"));
      if (s.status === "busy" && s.sessionId && pidAlive(s.pid)) out.add(s.sessionId);
    } catch {}
  }
  return out;
}
