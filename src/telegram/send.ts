import { errorMessage } from "../util.ts";
import { panelLink } from "../panel/config.ts";
import { api, TelegramError, upload, type Keyboard, type Message } from "./api.ts";
import { stripHtml } from "./html.ts";
import { where } from "./ids.ts";
import { forgetTopic } from "./topics.ts";

export interface SendExtra {
  reply_markup?: Keyboard;
  // Со звуком: конец хода и вопрос claude. Остальное уходит без уведомления.
  notify?: boolean;
}

const badMarkup = (e: unknown) => e instanceof TelegramError && /parse entities|can't find end/i.test(e.description);
const noThread = (e: unknown) => e instanceof TelegramError && /thread not found/i.test(e.description);

// Отправка в тему: HTML, при ошибке разметки — тем же текстом без неё.
export async function sendHtml(id: string, html: string, { notify, ...extra }: SendExtra = {}): Promise<Message> {
  const params = { ...where(id), text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true }, disable_notification: !notify, ...extra };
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

export interface SentImage {
  message: Message;
  photo: boolean;
  data: Buffer;
  filename: string;
  caption: string;
}

// Картинка в тему без звука: как фото, а если Telegram её фотографией не принимает (размер, пропорции, формат) — файлом.
export async function sendImage(id: string, data: Buffer, filename: string, captionHtml: string): Promise<SentImage | null> {
  const params = { ...where(id), caption: captionHtml, parse_mode: "HTML", disable_notification: true };
  const sent = (message: Message, photo: boolean) => ({ message, photo, data, filename, caption: captionHtml });
  try {
    return sent(await upload<Message>("sendPhoto", params, "photo", filename, data), true);
  } catch (e) {
    if (noThread(e)) {
      await forgetTopic(id);
      return null;
    }
    console.error(`[photo ${id}] ${errorMessage(e)}; отправляю файлом`);
    return sent(await upload<Message>("sendDocument", params, "document", filename, data), false);
  }
}

// Заменяет картинку в уже отправленном сообщении (без нового уведомления).
export async function replaceImage(old: SentImage, data: Buffer, filename: string, captionHtml: string): Promise<SentImage> {
  const media = { type: old.photo ? "photo" : "document", media: "attach://file", caption: captionHtml, parse_mode: "HTML" };
  await upload("editMessageMedia", { chat_id: old.message.chat.id, message_id: old.message.message_id, media }, "file", filename, data);
  return { ...old, data, filename, caption: captionHtml };
}
