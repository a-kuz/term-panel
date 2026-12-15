// id разговора Telegram — «<chat>_<thread>»; thread 0 — общий чат без темы (General).
import { groupFor } from "../groups.ts";
import { telegram } from "../config.ts";
import type { Message } from "./api.ts";

const ID_RE = /^(-?\d+)_(\d+)$/;

export const makeId = (chat: number, thread: number | undefined) => `${chat}_${thread || 0}`;

export const isTelegramId = (id: string) => ID_RE.test(id);

export function parseId(id: string): { chat: number; thread: number } {
  const m = id.match(ID_RE);
  if (!m) throw new Error(`не id Telegram: ${id}`);
  return { chat: Number(m[1]), thread: Number(m[2]) };
}

export function isGeneral(id: string): boolean {
  const { chat, thread } = parseId(id);
  return thread === 0 && groupFor(chat)?.forum !== false;
}
// General, в котором работает координатор группы.
export function isCoordinator(id: string): boolean {
  return isGeneral(id) && groupFor(parseId(id).chat)?.coordinator === true;
}

export const isPrivate = (id: string) => parseId(id).chat > 0;

// chat_id и message_thread_id для методов Bot API.
export function where(id: string): { chat_id: number; message_thread_id?: number } {
  const { chat, thread } = parseId(id);
  return thread ? { chat_id: chat, message_thread_id: thread } : { chat_id: chat };
}

// В группе message_thread_id бывает и у ответа в General, тема — только при is_topic_message.
export const idOf = (message: Message) =>
  makeId(message.chat.id, message.is_topic_message || message.chat.type === "private" ? message.message_thread_id : 0);

// У основной группы короткие имена, в остальных чатах id чата исключает пересечения номеров тем.
export function tmuxName(id: string): string {
  const { chat, thread } = parseId(id);
  return chat === telegram.chatId ? `cc-${thread}` : `cc-u${chat}_${thread}`;
}
