// Разговоры Claude Code на диске (~/.claude/projects/<папка>/<id>.jsonl) и рабочие папки WS_DIR.
import fs from "node:fs";
import path from "node:path";
import { PROJECTS_DIR, WS_DIR } from "../config.ts";
import { readSlice } from "../util.ts";

export interface SessionMeta {
  id: string;
  file: string;
  mtime: number;
  cwd: string | null;
  title: string | null;
}

export type PastSession = SessionMeta & { cwd: string; title: string };

export interface WorkDir {
  name: string;
  full: string;
  // Последняя работа claude в папке, иначе изменение самой папки.
  last: number;
}

const listDir = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

const mtime = (file: string): number | null => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

// Заголовок: имя, заданное пользователем, иначе сгенерированное, иначе последний запрос.
export function sessionMeta(file: string): SessionMeta {
  const st = fs.statSync(file);
  const meta: SessionMeta = { id: path.basename(file, ".jsonl"), file, mtime: st.mtimeMs, cwd: null, title: null };
  const scan = (text: string): string | null => {
    let custom = null, ai = null, prompt = null;
    for (const line of text.split("\n")) {
      if (!line.startsWith("{")) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (!meta.cwd && rec.cwd) meta.cwd = rec.cwd;
      if (rec.type === "custom-title" && rec.customTitle) custom = rec.customTitle;
      if (rec.type === "ai-title" && rec.aiTitle) ai = rec.aiTitle;
      if (rec.type === "last-prompt" && rec.lastPrompt) prompt = rec.lastPrompt;
    }
    return custom || ai || prompt;
  };
  meta.title = scan(readSlice(file, 0, Math.min(st.size, 256 * 1024)));
  meta.title = scan(readSlice(file, Math.max(0, st.size - 512 * 1024), Math.min(st.size, 512 * 1024))) || meta.title;
  return meta;
}

export function recentSessions({ cwd = null as string | null, limit = 10 } = {}): PastSession[] {
  const files: { file: string; mtime: number }[] = [];
  for (const dir of listDir(PROJECTS_DIR)) {
    for (const f of listDir(path.join(PROJECTS_DIR, dir))) {
      if (!f.endsWith(".jsonl")) continue;
      const file = path.join(PROJECTS_DIR, dir, f);
      const m = mtime(file);
      if (m !== null) files.push({ file, mtime: m });
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out: PastSession[] = [];
  for (const { file } of files.slice(0, 400)) {
    const m = sessionMeta(file);
    if (!m.title || !m.cwd || (cwd && m.cwd !== cwd)) continue;
    out.push(m as PastSession);
    if (out.length >= limit) break;
  }
  return out;
}

export function findSession(id: string): SessionMeta | null {
  for (const dir of listDir(PROJECTS_DIR)) {
    const file = path.join(PROJECTS_DIR, dir, `${id}.jsonl`);
    if (fs.existsSync(file)) return sessionMeta(file);
  }
  return null;
}

// Папки WS_DIR, сверху те, где недавно работал claude.
export function recentWorkDirs(): WorkDir[] {
  const dirs: (WorkDir & { enc: string })[] = [];
  for (const name of listDir(WS_DIR)) {
    if (name.startsWith(".")) continue;
    const full = path.join(WS_DIR, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) dirs.push({ name, full, enc: full.replace(/[^A-Za-z0-9]/g, "-"), last: st.mtimeMs });
  }
  // Папка проекта Claude — путь с заменой не-латиницы на «-»; подпапки и соседи с общим префиксом
  // достаются самой длинной подходящей папке из WS_DIR.
  const byLength = [...dirs].sort((a, b) => b.enc.length - a.enc.length);
  for (const proj of listDir(PROJECTS_DIR)) {
    const d = byLength.find((x) => proj === x.enc || proj.startsWith(x.enc + "-"));
    if (!d) continue;
    for (const f of listDir(path.join(PROJECTS_DIR, proj))) {
      if (!f.endsWith(".jsonl")) continue;
      d.last = Math.max(d.last, mtime(path.join(PROJECTS_DIR, proj, f)) ?? 0);
    }
  }
  return dirs.sort((a, b) => b.last - a.last).map(({ name, full, last }) => ({ name, full, last }));
}
