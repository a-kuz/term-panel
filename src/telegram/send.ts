import fs from "node:fs";
import path from "node:path";
import { errorMessage } from "../util.ts";
import { panelLink } from "../panel/config.ts";
import { api, TelegramError, upload, type Keyboard, type Message } from "./api.ts";
import { stripHtml } from "./html.ts";
import { isGeneral, isPrivate, where } from "./ids.ts";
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
    await api("editMessageText", { chat_id: message.chat.id, message_id: message.message_id, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
  } catch (e) {
    if (!/not modified/.test(errorMessage(e))) console.error(`[edit] ${errorMessage(e)}`);
  }
}

// «Печатает…» в General видно только с message_thread_id 1; остальные методы эту единицу не принимают.
export const typing = (id: string) =>
  api("sendChatAction", { ...where(id), ...(!isPrivate(id) && isGeneral(id) ? { message_thread_id: 1 } : {}), action: "typing" }).catch(() => {});

export function terminalRow(session: string): Keyboard["inline_keyboard"] {
  const url = panelLink(session);
  return url ? [[{ text: "🖥 Терминал", url }]] : [];
}

export function terminalButton(session: string): SendExtra {
  const rows = terminalRow(session);
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

export interface Image {
  data: Buffer;
  filename: string;
  caption: string;
}

export interface SentImage {
  message: Message;
  photo: boolean;
}

// Картинка в тему без звука: как фото, а если Telegram её фотографией не принимает (размер, пропорции, формат) — файлом.
export async function sendImage(id: string, img: Image): Promise<SentImage | null> {
  const params = { ...where(id), caption: img.caption, parse_mode: "HTML", disable_notification: true };
  try {
    return { message: await upload<Message>("sendPhoto", params, [{ field: "photo", filename: img.filename, data: img.data }]), photo: true };
  } catch (e) {
    if (noThread(e)) {
      await forgetTopic(id);
      return null;
    }
    console.error(`[photo ${id}] ${errorMessage(e)}; отправляю файлом`);
    return { message: await upload<Message>("sendDocument", params, [{ field: "document", filename: img.filename, data: img.data }]), photo: false };
  }
}

// Другая картинка в уже отправленном сообщении: правка, без уведомления.
export async function replaceImage(sent: SentImage, img: Image): Promise<void> {
  const media = { type: sent.photo ? "photo" : "document", media: "attach://file", caption: img.caption, parse_mode: "HTML" };
  await upload("editMessageMedia", { chat_id: sent.message.chat.id, message_id: sent.message.message_id, media }, [{ field: "file", filename: img.filename, data: img.data }]);
}

// Картинки без звука: по 10 альбомом, а если альбом не принят — по одной.
export async function sendImages(id: string, images: Image[]): Promise<void> {
  for (let at = 0; at < images.length; at += 10) {
    const batch = images.slice(at, at + 10);
    try {
      if (batch.length === 1) {
        await sendImage(id, batch[0]);
        continue;
      }
      const media = batch.map((img, i) => ({ type: "photo", media: `attach://f${i}`, caption: img.caption, parse_mode: "HTML" }));
      await upload("sendMediaGroup", { ...where(id), media, disable_notification: true }, batch.map((img, i) => ({ field: `f${i}`, filename: img.filename, data: img.data })));
    } catch (e) {
      if (noThread(e)) return forgetTopic(id);
      console.error(`[album ${id}] ${errorMessage(e)}; отправляю по одной`);
      for (const img of batch) await sendImage(id, img).catch((err) => console.error(`[photo ${id}] ${errorMessage(err)}`));
    }
  }
}

// Предел Bot API на загрузку файла.
const MAX_FILE = 50 * 1024 * 1024;

// Файлы от claude документами без звука, по одному. Итог — строкой для claude.
export async function sendFiles(id: string, files: string[]): Promise<string> {
  const sent: string[] = [];
  const failed: string[] = [];
  for (const file of files) {
    const name = path.basename(file);
    try {
      const size = fs.statSync(file).size;
      if (size > MAX_FILE) throw new Error(`${(size / 1024 / 1024).toFixed(1)} МБ, Telegram принимает от бота до 50 МБ`);
      await upload("sendDocument", { ...where(id), disable_notification: true }, [{ field: "document", filename: name, data: fs.readFileSync(file) }], 300_000);
      sent.push(name);
    } catch (e) {
      if (noThread(e)) await forgetTopic(id);
      console.error(`[file ${id}] ${file}: ${errorMessage(e)}`);
      failed.push(`${file}: ${errorMessage(e)}`);
    }
  }
  if (!failed.length) return `ok: отправлено в чат: ${sent.join(", ")}`;
  return [sent.length ? `отправлено: ${sent.join(", ")}` : "", `не отправлено:\n${failed.join("\n")}`].filter(Boolean).join("\n");
}
