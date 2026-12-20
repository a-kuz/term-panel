// Списки с кнопками: папки из WS_DIR, прошлые разговоры, живые claude.
import os from "node:os";
import path from "node:path";
import { recentSessions, recentWorkDirs, runningClaudes, type WorkDir } from "../core/index.ts";
import { clip, oneLine, shortHome } from "../util.ts";
import { api, type Keyboard, type Message } from "./api.ts";
import { code } from "./html.ts";
import { idOf, isGeneral } from "./ids.ts";
import { say, sendHtml, editHtml } from "./send.ts";
import { changeDir, conv, isBlankPrivateTopic, openTopic } from "./topics.ts";

const PAGE = 12;

// new — новая тема в выбранной папке, cd — сменить папку темы.
type DirMode = "new" | "cd";

interface DirPicker {
  mode: DirMode;
  id: string;
  dirs: WorkDir[];
}

const dirPickers = new Map<string, DirPicker>();

function dirKeyboard(p: DirPicker, page: number): Keyboard {
  const slice = p.dirs.slice(page * PAGE, (page + 1) * PAGE);
  const rows: Keyboard["inline_keyboard"] = [];
  for (let i = 0; i < slice.length; i += 2) {
    rows.push(slice.slice(i, i + 2).map((d, j) => ({ text: clip(d.name, 24), callback_data: `d:${page * PAGE + i + j}` })));
  }
  const nav = [];
  if (page > 0) nav.push({ text: "«", callback_data: `dp:${page - 1}` });
  nav.push({ text: "🏠 ~", callback_data: "d:home" });
  if ((page + 1) * PAGE < p.dirs.length) nav.push({ text: "»", callback_data: `dp:${page + 1}` });
  rows.push(nav);
  return { inline_keyboard: rows };
}

export async function sendDirPicker(id: string, mode: DirMode): Promise<void> {
  const p: DirPicker = { mode, id, dirs: recentWorkDirs() };
  const title = mode === "new" ? "Папка для новой темы:" : `Сейчас ${code(shortHome(conv(id).cwd))}. Новая папка:`;
  const m = await sendHtml(id, title, { reply_markup: dirKeyboard(p, 0) });
  dirPickers.set(`${m.chat.id}:${m.message_id}`, p);
}

// Нажатие в списке папок. Возвращает текст всплывающего ответа или null.
export async function onDirButton(message: Message, value: string, isPage: boolean): Promise<string | null> {
  const key = `${message.chat.id}:${message.message_id}`;
  const p = dirPickers.get(key);
  if (!p || p.id !== idOf(message)) return "Список устарел, вызови команду ещё раз";
  if (isPage) {
    await api("editMessageReplyMarkup", { chat_id: message.chat.id, message_id: message.message_id, reply_markup: dirKeyboard(p, Number(value)) });
    return null;
  }
  const dir = value === "home" ? { name: "home", full: os.homedir() } : p.dirs[Number(value)];
  if (!dir) return "Нет такой папки";
  dirPickers.delete(key);
  await editHtml(message, `📂 ${code(shortHome(dir.full))}`);
  if (p.mode === "new") await openTopic(dir.name, dir.full, p.id);
  else await changeDir(p.id, dir.full);
  return null;
}

// В теме с claude — разговоры её папки, вне темы и в пустой теме (или с all) — все.
export async function sendResumeList(id: string, all: boolean): Promise<void> {
  const local = !isGeneral(id) && !isBlankPrivateTopic(id) && !all;
  const cwd = local ? conv(id).cwd : null;
  const list = recentSessions({ cwd });
  if (!list.length) {
    await say(id, "Разговоров не нашёл" + (cwd ? ` в ${code(shortHome(cwd))}. Все: /resume all` : ""));
    return;
  }
  const rows = list.map((m) => [{
    text: `${oneLine(m.title).slice(0, 44)} · ${ago(m.mtime)}${local ? "" : " · " + path.basename(m.cwd)}`,
    callback_data: `r:${m.id}`,
  }]);
  await say(id, isGeneral(id) || isBlankPrivateTopic(id) ? "Продолжить в новой теме:" : "Продолжить в этой теме:", { reply_markup: { inline_keyboard: rows } });
}

export async function sendAttachList(id: string): Promise<void> {
  const list = await runningClaudes();
  if (!list.length) {
    await say(id, "Живых claude в rex, кроме сессий бота, нет.");
    return;
  }
  const rows = list.map((s) => [{
    text: `${oneLine(s.title).slice(0, 36)} · ${path.basename(s.cwd)} · ${s.status ?? "?"}`,
    callback_data: `a:${s.pid}`,
  }]);
  await say(id, isGeneral(id) || isBlankPrivateTopic(id) ? "Подключить в новой теме:" : "Подключить к этой теме:", { reply_markup: { inline_keyboard: rows } });
}

function ago(ms: number): string {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return `${m} мин`;
  if (m < 48 * 60) return `${Math.round(m / 60)} ч`;
  return `${Math.round(m / 1440)} дн`;
}
