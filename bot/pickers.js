// Списки с кнопками: папки из WS_DIR, прошлые разговоры, живые claude.
import os from "node:os";
import path from "node:path";
import { CHAT_ID, esc, shortHome } from "./config.js";
import { topic } from "./state.js";
import { api, say, sendHtml } from "./telegram.js";
import { recentWsDirs, recentSessions, ago } from "./history.js";
import { liveClaudes } from "./registry.js";
import { openTopic, changeDir } from "./topics.js";

const PICKER_PAGE = 12;
const dirPickers = new Map(); // message_id → { mode, thread, dirs }

function dirMarkup(p, page) {
  const slice = p.dirs.slice(page * PICKER_PAGE, (page + 1) * PICKER_PAGE);
  const rows = [];
  for (let i = 0; i < slice.length; i += 2) {
    rows.push(slice.slice(i, i + 2).map((d, j) => ({
      text: d.name.length > 24 ? d.name.slice(0, 23) + "…" : d.name,
      callback_data: `d:${page * PICKER_PAGE + i + j}`,
    })));
  }
  const nav = [];
  if (page > 0) nav.push({ text: "«", callback_data: `dp:${page - 1}` });
  nav.push({ text: "🏠 ~", callback_data: "d:home" });
  if ((page + 1) * PICKER_PAGE < p.dirs.length) nav.push({ text: "»", callback_data: `dp:${page + 1}` });
  rows.push(nav);
  return { inline_keyboard: rows };
}

// mode: "new" — новая тема в выбранной папке, "cd" — сменить папку темы.
export async function sendDirPicker(thread, mode) {
  const p = { mode, thread, dirs: recentWsDirs() };
  const title = mode === "new" ? "Папка для новой темы:" : `Сейчас <code>${esc(shortHome(topic(thread).cwd))}</code>. Новая папка:`;
  const m = await sendHtml(thread, title, { reply_markup: dirMarkup(p, 0) });
  dirPickers.set(m.message_id, p);
}

// Возвращает текст для всплывающего ответа на нажатие или null.
export async function onDirButton(message, value, isPage) {
  const p = dirPickers.get(message.message_id);
  if (!p) return "Список устарел, вызови команду ещё раз";
  if (isPage) {
    await api("editMessageReplyMarkup", { chat_id: CHAT_ID, message_id: message.message_id, reply_markup: dirMarkup(p, Number(value)) });
    return null;
  }
  const dir = value === "home" ? { name: "home", full: os.homedir() } : p.dirs[Number(value)];
  if (!dir) return "Нет такой папки";
  dirPickers.delete(message.message_id);
  await api("editMessageText", { chat_id: CHAT_ID, message_id: message.message_id, text: `📂 <code>${esc(shortHome(dir.full))}</code>`, parse_mode: "HTML" }).catch(() => {});
  if (p.mode === "new") await openTopic(dir.name, dir.full, p.thread);
  else await changeDir(p.thread, dir.full);
  return null;
}

// В теме — разговоры её папки, иначе (или с all) — все.
export async function sendResumeList(thread, all) {
  const local = thread && !all;
  const list = recentSessions({ cwd: local ? topic(thread).cwd : null });
  if (!list.length) return say(thread, "Разговоров не нашёл" + (local ? ` в <code>${esc(shortHome(topic(thread).cwd))}</code>. Все: /resume all` : ""));
  const rows = list.map((m) => [{
    text: `${m.title.replace(/\s+/g, " ").slice(0, 44)} · ${ago(m.mtime)}${local ? "" : " · " + path.basename(m.cwd)}`,
    callback_data: `r:${m.id}`,
  }]);
  return say(thread, thread ? "Продолжить в этой теме:" : "Продолжить в новой теме:", { reply_markup: { inline_keyboard: rows } });
}

export async function sendAttachList(thread) {
  const list = liveClaudes();
  if (!list.length) return say(thread, "Живых claude в tmux, кроме сессий бота, нет.");
  const rows = list.map((s) => [{
    text: `${s.title.replace(/\s+/g, " ").slice(0, 36)} · ${s.tmuxSession} · ${s.status || "?"}`,
    callback_data: `a:${s.pid}`,
  }]);
  return say(thread, thread ? "Подключить к этой теме:" : "Подключить в новой теме:", { reply_markup: { inline_keyboard: rows } });
}
