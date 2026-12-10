import { errorMessage } from "../util.ts";
import { panelLink } from "../panel/config.ts";
import { api, TelegramError, upload, type Keyboard, type Message } from "./api.ts";
import { stripHtml } from "./html.ts";
import { where } from "./ids.ts";
import { forgetTopic } from "./topics.ts";

export interface SendExtra {
  reply_markup?: Keyboard;
}

const badMarkup = (e: unknown) => e instanceof TelegramError && /parse entities|can't find end/i.test(e.description);
const noThread = (e: unknown) => e instanceof TelegramError && /thread not found/i.test(e.description);

// Отправка в тему: HTML, при ошибке разметки — тем же текстом без неё.
export async function sendHtml(id: string, html: string, extra: SendExtra = {}): Promise<Message> {
  const params = { ...where(id), text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra };
  try {
    return await api<Message>("sendMessage", params);
  } catch (e) {
    if (!badMarkup(e)) throw e;
    return api<Message>("sendMessage", { ...params, parse_mode: undefined, text: stripHtml(html) });
  }
}

export async function say(id: string, html: string, extra?: SendExtra): Promise<Message | null> {
  try {
    return await sendHtml(id, html, extra);
  } catch (e) {
    if (noThread(e)) await forgetTopic(id);
    else console.error(`[send ${id}] ${errorMessage(e)}`);
    return null;
  }
}

export async function editHtml(message: Message, html: string, extra: SendExtra = {}): Promise<void> {
  try {
    await api("editMessageText", { chat_id: message.chat.id, message_id: message.message_id, text: html, parse_mode: "HTML", ...extra });
  } catch (e) {
    if (!/not modified/.test(errorMessage(e))) console.error(`[edit] ${errorMessage(e)}`);
  }
}

export const typing = (id: string) => api("sendChatAction", { ...where(id), action: "typing" }).catch(() => {});

export function terminalRow(session: string): Keyboard["inline_keyboard"] {
  const url = panelLink(session);
  return url ? [[{ text: "🖥 Терминал", url }]] : [];
}

export function terminalButton(session: string): SendExtra {
  const rows = terminalRow(session);
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

// Картинка в тему: как фото, а если Telegram её фотографией не принимает (размер, пропорции, формат) — файлом.
export async function sendImage(id: string, data: Buffer, filename: string, captionHtml: string, silent = false): Promise<void> {
  const params = { ...where(id), caption: captionHtml, parse_mode: "HTML", ...(silent ? { disable_notification: true } : {}) };
  try {
    await upload("sendPhoto", params, "photo", filename, data);
  } catch (e) {
    if (noThread(e)) return forgetTopic(id);
    console.error(`[photo ${id}] ${errorMessage(e)}; отправляю файлом`);
    await upload("sendDocument", params, "document", filename, data);
  }
}
