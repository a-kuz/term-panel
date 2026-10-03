// Разговоры Claude Code на диске: ~/.claude/projects/<папка>/<id>.jsonl.
import fs from "node:fs";
import path from "node:path";
import { PROJECTS_DIR, WS_DIR } from "./config.js";

function readSlice(file, start, length) {
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, start);
  fs.closeSync(fd);
  return buf.subarray(0, n).toString("utf8");
}

// Заголовок: имя, заданное пользователем, иначе сгенерированное, иначе последний запрос.
export function sessionMeta(file) {
  const st = fs.statSync(file);
  const meta = { id: path.basename(file, ".jsonl"), file, mtime: st.mtimeMs, cwd: null, title: null };
  const scan = (text) => {
    let custom = null, ai = null, prompt = null;
    for (const line of text.split("\n")) {
      if (!line.startsWith("{")) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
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

export function recentSessions({ cwd = null, limit = 10 } = {}) {
  const files = [];
  for (const dir of fs.readdirSync(PROJECTS_DIR)) {
    let entries;
    try { entries = fs.readdirSync(path.join(PROJECTS_DIR, dir)); } catch { continue; }
    for (const f of entries) {
      if (!f.endsWith(".jsonl")) continue;
      const file = path.join(PROJECTS_DIR, dir, f);
      try { files.push({ file, mtime: fs.statSync(file).mtimeMs }); } catch {}
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const { file } of files.slice(0, 400)) {
    const m = sessionMeta(file);
    if (!m.title || !m.cwd || (cwd && m.cwd !== cwd)) continue;
    out.push(m);
    if (out.length >= limit) break;
  }
  return out;
}

export function findSession(id) {
  for (const dir of fs.readdirSync(PROJECTS_DIR)) {
    const file = path.join(PROJECTS_DIR, dir, `${id}.jsonl`);
    if (fs.existsSync(file)) return sessionMeta(file);
  }
  return null;
}

// Папки WS_DIR, сверху те, где недавно работал claude, иначе по дате изменения папки.
export function recentWsDirs() {
  const dirs = [];
  for (const name of fs.readdirSync(WS_DIR)) {
    if (name.startsWith(".")) continue;
    const full = path.join(WS_DIR, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) dirs.push({ name, full, enc: full.replace(/[^A-Za-z0-9]/g, "-"), last: st.mtimeMs });
  }
  // Папка проекта Claude — путь с заменой не-латиницы на «-»; подпапки и соседи с общим префиксом
  // достаются самой длинной подходящей папке из WS_DIR.
  const byLength = [...dirs].sort((a, b) => b.enc.length - a.enc.length);
  for (const proj of fs.readdirSync(PROJECTS_DIR)) {
    const d = byLength.find((x) => proj === x.enc || proj.startsWith(x.enc + "-"));
    if (!d) continue;
    let files;
    try { files = fs.readdirSync(path.join(PROJECTS_DIR, proj)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      try { d.last = Math.max(d.last, fs.statSync(path.join(PROJECTS_DIR, proj, f)).mtimeMs); } catch {}
    }
  }
  return dirs.sort((a, b) => b.last - a.last);
}

export function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return `${m} мин`;
  if (m < 48 * 60) return `${Math.round(m / 60)} ч`;
  return `${Math.round(m / 1440)} дн`;
}
