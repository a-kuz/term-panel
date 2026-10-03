// Ответы claude из jsonl-транскрипта → сообщения в тему.
import fs from "node:fs";
import { esc } from "./config.js";
import { topic, rt, saveState } from "./state.js";
import { say } from "./telegram.js";
import { mdToHtml, chunkMd } from "./markdown.js";

const SILENT_TOOLS = new Set(["AskUserQuestion", "TodoWrite", "TaskCreate", "TaskUpdate"]);

function toolLine(block) {
  const i = block.input || {};
  const arg = i.command ?? i.file_path ?? i.notebook_path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.skill ?? "";
  const first = String(arg).split("\n")[0];
  const short = first.length > 160 ? first.slice(0, 159) + "…" : first;
  return `🔧 <b>${esc(block.name)}</b>${short ? ` <code>${esc(short)}</code>` : ""}`;
}

export function readTranscript(thread) {
  const t = topic(thread);
  if (!t.transcript || !fs.existsSync(t.transcript)) return;
  const size = fs.statSync(t.transcript).size;
  if (t.pos === undefined || t.pos > size) t.pos = size;
  if (size === t.pos) return;
  const fd = fs.openSync(t.transcript, "r");
  const buf = Buffer.alloc(size - t.pos);
  fs.readSync(fd, buf, 0, buf.length, t.pos);
  fs.closeSync(fd);
  const text = buf.toString("utf8");
  const end = text.lastIndexOf("\n");
  if (end < 0) return;
  t.pos += Buffer.byteLength(text.slice(0, end + 1));
  saveState();
  const r = rt(thread);
  for (const line of text.slice(0, end).split("\n")) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type !== "assistant" || rec.isSidechain || !Array.isArray(rec.message?.content)) continue;
    for (const b of rec.message.content) {
      if (b.type === "text" && b.text?.trim()) r.outbox.push({ md: b.text });
      else if (b.type === "tool_use" && t.verbose && !SILENT_TOOLS.has(b.name)) r.outbox.push({ html: toolLine(b) });
    }
  }
}

// Склеивает накопленное в сообщения до 4000 символов: строки инструментов — подряд, текст — по кускам.
export async function flushOutbox(thread) {
  const r = rt(thread);
  if (r.flushing || !r.outbox.length) return;
  r.flushing = true;
  const parts = [];
  for (const it of r.outbox.splice(0)) {
    if (it.html) parts.push({ html: it.html, tool: true });
    else for (const chunk of chunkMd(it.md)) parts.push({ html: mdToHtml(chunk) });
  }
  const messages = [];
  let cur = "";
  let prevTool = false;
  for (const p of parts) {
    const sep = cur ? (p.tool && prevTool ? "\n" : "\n\n") : "";
    if (cur && cur.length + sep.length + p.html.length > 4000) { messages.push(cur); cur = ""; }
    cur += (cur ? sep : "") + p.html;
    prevTool = !!p.tool;
  }
  if (cur) messages.push(cur);
  try {
    for (const m of messages) await say(thread, m);
  } finally {
    r.flushing = false;
  }
}
