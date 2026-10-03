// Ход claude → Telegram. Ответы и вызовы инструментов берутся из jsonl-транскрипта (там они
// появляются целыми блоками), строка статуса — с экрана tmux. В личном чате ход идёт живым
// черновиком (sendMessageDraft) и в конце становится сообщением; в группе блоки уходят сразу.
import fs from "node:fs";
import { esc } from "./config.js";
import { topic, rt, saveState, isPrivate, paneTarget } from "./state.js";
import { api, say, where } from "./telegram.js";
import { capture } from "./tmux.js";
import { mdToHtml, chunkMd } from "./markdown.js";

const SILENT_TOOLS = new Set(["AskUserQuestion", "TodoWrite", "TaskCreate", "TaskUpdate"]);
const LIMIT = 3900;
const DRAFT_EVERY_MS = 900;

function toolLine(block) {
  const i = block.input || {};
  const arg = i.command ?? i.file_path ?? i.notebook_path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.skill ?? "";
  const first = String(arg).split("\n")[0];
  const short = first.length > 120 ? first.slice(0, 119) + "…" : first;
  return `🔧 <b>${esc(block.name)}</b>${short ? ` <code>${esc(short)}</code>` : ""}`;
}

const newTurn = () => ({ tools: [], texts: [], draftId: (Date.now() % 2_000_000_000) + 1, frame: "", drafted: false, lastDraftAt: 0 });

export function readTranscript(key) {
  const t = topic(key);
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
  const r = rt(key);
  for (const line of text.slice(0, end).split("\n")) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type !== "assistant" || rec.isSidechain || !Array.isArray(rec.message?.content)) continue;
    for (const b of rec.message.content) {
      if (b.type === "text" && b.text?.trim()) (r.turn ??= newTurn()).texts.push(b.text);
      else if (b.type === "tool_use" && t.verbose && !SILENT_TOOLS.has(b.name)) (r.turn ??= newTurn()).tools.push(toolLine(b));
    }
  }
}

// Текст хода в HTML-кусках, каждый не длиннее LIMIT.
const textParts = (turn) => turn.texts.flatMap((md) => chunkMd(md)).map(mdToHtml);

function pack(parts, head = "") {
  const messages = [];
  let cur = head;
  for (const p of parts) {
    if (cur && cur.length + 2 + p.length > LIMIT) { messages.push(cur); cur = ""; }
    cur += (cur ? "\n\n" : "") + p;
  }
  if (cur) messages.push(cur);
  return messages;
}

function toolsBlock(tools, expandable) {
  if (!tools.length) return "";
  const shown = tools.slice(-12);
  const more = tools.length - shown.length;
  return `<blockquote${expandable ? " expandable" : ""}>${more ? `… ещё ${more}\n` : ""}${shown.join("\n")}</blockquote>`;
}

// Строка статуса claude внизу экрана, например «✢ Determining… (7s · ↓ 78 tokens)».
async function statusLine(key) {
  try {
    const screen = await capture(paneTarget(key), 20);
    for (const line of screen.split("\n").reverse()) {
      const m = line.match(/^\s*[✻·✽✢✶]\s+(\S.*…\s*\(.+\))\s*$/u);
      if (m) return m[1];
    }
  } catch {}
  return null;
}

async function pushDraft(key, html) {
  const r = rt(key);
  const turn = r.turn;
  if (!html || html === turn.frame) return;
  try {
    await api("sendMessageDraft", { ...where(key), draft_id: turn.draftId, text: html, parse_mode: "HTML" });
    turn.frame = html;
    turn.drafted = true;
    turn.lastDraftAt = Date.now();
  } catch (e) {
    console.error(`[draft] ${e.message}; дальше без черновиков`);
    r.noDraft = true;
  }
}

async function renderDraft(key) {
  const turn = rt(key).turn;
  const status = await statusLine(key);
  const parts = textParts(turn);
  // В черновик влезает хвост ответа: последние куски, которые помещаются в лимит.
  const head = [status ? `<i>${esc(status)}</i>` : "", toolsBlock(turn.tools.slice(-6), false)].filter(Boolean).join("\n");
  const tail = [];
  let len = head.length;
  for (let i = parts.length - 1; i >= 0 && len + parts[i].length + 2 <= LIMIT; i--) { tail.unshift(parts[i]); len += parts[i].length + 2; }
  return [head, ...tail].filter(Boolean).join("\n\n") || "<i>…</i>";
}

// Отправить накопленное и начать ход заново. Последний кадр черновика должен совпасть с первым
// сообщением, иначе клиент Telegram оставляет черновик висеть рядом с ответом.
async function finalize(key) {
  const r = rt(key);
  const turn = r.turn;
  r.turn = null;
  const messages = pack(textParts(turn), toolsBlock(turn.tools, true));
  if (!messages.length) return;
  if (turn.drafted && !r.noDraft) await pushDraft(key, messages[0]).catch(() => {});
  for (const m of messages) await say(key, m);
}

async function deliverGroup(key) {
  const r = rt(key);
  const turn = r.turn;
  r.turn = null;
  // Инструменты без текста пока копим: уйдут одной цитатой вместе со следующим текстом или в конце хода.
  if (!turn.texts.length && r.busy) { r.turn = turn; return; }
  for (const m of pack(textParts(turn), toolsBlock(turn.tools, true))) await say(key, m);
}

export async function flushOutput(key, { final = false } = {}) {
  const r = rt(key);
  if (r.flushing || !r.turn) return;
  r.flushing = true;
  try {
    const streaming = isPrivate(key) && !r.noDraft;
    if (!streaming) return await deliverGroup(key);
    if (final || !r.busy) return await finalize(key);
    // Длинный ход: готовые куски уходят сообщениями, черновик продолжается с остатком.
    if (textParts(r.turn).join("").length > LIMIT * 2) return await finalize(key);
    if (Date.now() - r.turn.lastDraftAt >= DRAFT_EVERY_MS) await pushDraft(key, await renderDraft(key));
  } finally {
    r.flushing = false;
  }
}

// Ход начался: в личке сразу показываем черновик со статусом.
export function startTurn(key) {
  const r = rt(key);
  r.busy = true;
  r.busySince = Date.now();
  r.turn ??= newTurn();
}

export function endTurn(key) {
  const r = rt(key);
  r.busy = false;
  r.busySince = 0;
}
