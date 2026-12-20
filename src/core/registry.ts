// Живые claude из реестра ~/.claude/sessions/<pid>.json: id разговора, папка, статус; блок rex — из окружения процесса.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REGISTRY_DIR } from "../config.ts";
import { findSession } from "./history.ts";
import { conversations } from "./store.ts";

interface RegistryEntry {
  pid: number;
  sessionId: string;
  cwd: string;
  status?: string;
  name?: string;
}

export interface RunningClaude {
  pid: number;
  sessionId: string;
  cwd: string;
  status: string | null;
  block: string;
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

// Запись живого claude.
export function registryEntry(pid: number): RegistryEntry | null {
  let s: RegistryEntry;
  try {
    s = JSON.parse(fs.readFileSync(path.join(REGISTRY_DIR, `${pid}.json`), "utf8"));
  } catch {
    return null;
  }
  return pidAlive(s.pid) && s.sessionId ? s : null;
}

// Блоки rex, в которых работают процессы. claude внутри tmux не годится: ввод в блок попал бы в tmux.
function blocksOf(pids: number[]): Promise<Map<number, string>> {
  return new Promise((resolve, reject) => {
    if (!pids.length) return resolve(new Map());
    execFile("/bin/ps", ["eww", "-o", "pid=,command=", "-p", pids.join(",")], { timeout: 5000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      // ps отвечает кодом 1, если какого-то из процессов уже нет.
      if (err && err.code !== 1) return reject(err);
      const out = new Map<number, string>();
      for (const line of stdout.split("\n")) {
        const pid = line.match(/^\s*(\d+)\s/);
        const block = line.match(/\sREX_BLOCK=(block:[0-9a-f-]+)/);
        if (pid && block && !/\sTMUX_PANE=%/.test(line)) out.set(Number(pid[1]), block[1]);
      }
      resolve(out);
    });
  });
}

function describe(s: RegistryEntry, block: string): RunningClaude {
  const meta = findSession(s.sessionId);
  return {
    pid: s.pid,
    sessionId: s.sessionId,
    cwd: s.cwd,
    status: s.status ?? null,
    block,
    title: meta?.title || s.name || path.basename(s.cwd),
    transcript: meta?.file ?? null,
  };
}

export async function runningClaude(pid: number): Promise<RunningClaude | null> {
  const s = registryEntry(pid);
  const block = s && (await blocksOf([pid])).get(pid);
  return s && block ? describe(s, block) : null;
}

// claude в терминалах rex, ещё не подключённые к разговорам. Сессии самого бота сюда не попадают:
// REX_BLOCK он из их окружения убирает.
export async function runningClaudes(): Promise<RunningClaude[]> {
  if (!fs.existsSync(REGISTRY_DIR)) return [];
  const taken = new Set(Object.values(conversations).flatMap((c) => (c.running && c.attached ? [c.attached.block] : [])));
  const entries = fs.readdirSync(REGISTRY_DIR).flatMap((f) => {
    const m = f.match(/^(\d+)\.json$/);
    const s = m && registryEntry(Number(m[1]));
    return s ? [s] : [];
  });
  const blocks = await blocksOf(entries.map((s) => s.pid));
  return entries.flatMap((s) => {
    const block = blocks.get(s.pid);
    return block && !taken.has(block) ? [describe(s, block)] : [];
  });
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
