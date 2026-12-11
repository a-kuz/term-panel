// Вызовы MCP telegram-user в ходе. Показываются по результату: чтение — строкой в цитате инструментов
// («📥 Чат: 20 сообщ.»), отправка от имени пользователя — отдельным блоком с адресатом и текстом.
// Имена чатов берутся из результатов самих инструментов (list_chats, контакты, история лички).
import path from "node:path";
import { clip, oneLine } from "../util.ts";
import { code, esc } from "./html.ts";

const PREFIX = "mcp__telegram-user__";

export const isTelegramTool = (name: string) => name.startsWith(PREFIX);

export type Rendered = { kind: "line"; html: string } | { kind: "card"; html: string };

export interface ToolResult {
  isError: boolean;
  text: string;
}

type Input = Record<string, unknown>;
type Item = Record<string, unknown>;

// Ответы telegram-mcp об успешной отправке; любой другой текст — ошибка, флага is_error сервер не ставит.
// После текста сервер может дописать id отправленного: «… message_id=2765».
const SENT: Record<string, RegExp> = {
  send_message: /^Message sent successfully\.(\s+message_id=\d+)?$/,
  reply_to_message: /^Replied to message \S+ in chat \S+\.(\s+message_id=\d+)?$/,
  send_file: /^(File sent to chat .+ from .+|Album sent to chat .+ with \d+ files)\.(\s+message_id=\d+)?$/,
  edit_message: /^Message \S+ edited\.(\s+message_id=\d+)?$/,
};

let names: Record<string, string> = {};
let persist = () => {};

// Хранилище имён чатов: id → название.
export function useChatNames(store: Record<string, string>, onChange: () => void): void {
  names = store;
  persist = onChange;
}

// Ответ MCP: {"result": "<JSON или текст>"}.
function parseResult(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  const result = (value as { result?: unknown })?.result;
  if (typeof result !== "string") return result ?? value;
  try {
    return JSON.parse(result);
  } catch {
    return result;
  }
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
// Контакт без фамилии приходит как «Имя None».
const personName = (v: unknown) => oneLine(str(v)).replace(/\s+None$/, "");
const isNumericId = (v: string) => /^-?\d+$/.test(v);

function learn(tool: string, input: Input, items: Item[]): void {
  let changed = false;
  const remember = (id: unknown, name: unknown) => {
    const key = str(id), value = personName(name);
    if (!isNumericId(key) || !value || value === "None" || names[key] === value) return;
    names[key] = value;
    changed = true;
  };
  for (const it of items) {
    remember(it.chat_id ?? it.id, it.title ?? it.name);
  }
  // История лички: входящие сообщения подписаны собеседником, его id совпадает с id чата.
  const chat = str(input.chat_id);
  if (/^(get_history|list_messages|get_messages|search_messages|get_message_context)$/.test(tool) && /^\d+$/.test(chat)) {
    const incoming = items.find((it) => str(it.sender_id) === chat && it.sender);
    if (incoming) remember(chat, incoming.sender);
  }
  if (changed) persist();
}

function chatUrl(chat: string, messageId?: unknown): string | null {
  const msg = messageId === undefined || messageId === null ? "" : `/${encodeURIComponent(str(messageId))}`;
  if (/^-100\d+$/.test(chat)) return `https://t.me/c/${chat.slice(4)}${msg}`;
  if (!isNumericId(chat)) return `https://t.me/${encodeURIComponent(chat.replace(/^@/, ""))}${msg}`;
  if (/^\d+$/.test(chat) && !msg) return `tg://user?id=${chat}`;
  return null;
}

const link = (url: string | null, html: string) => (url ? `<a href="${esc(url)}">${html}</a>` : html);

function chatHtml(chatId: unknown): string {
  const chat = str(chatId);
  if (!chat) return "?";
  if (chat === "me" || chat === "self") return "<b>Избранное</b>";
  const label = isNumericId(chat) ? names[chat] ?? chat : "@" + chat.replace(/^@/, "");
  return link(chatUrl(chat), `<b>${esc(clip(label, 40))}</b>`);
}

const messageHtml = (chatId: unknown, messageId: unknown) => link(chatUrl(str(chatId), messageId), `#${esc(str(messageId))}`);

const quote = (text: unknown) => (str(text).trim() ? `\n<blockquote expandable>${esc(clip(str(text).trim(), 1500))}</blockquote>` : "");

const files = (v: unknown) => (Array.isArray(v) ? v : [v]).map((f) => code(path.basename(str(f)))).join(", ");

function namesOf(items: Item[]): string {
  const shown = items.slice(0, 3).map((it) => esc(clip(personName(it.title ?? it.name ?? it.username ?? it.id), 30)));
  return shown.join(", ") + (items.length > 3 ? ` и ещё ${items.length - 3}` : "");
}

// result не передан — ход кончился раньше, чем пришёл результат.
export function renderTelegramTool(name: string, input: Input, result?: ToolResult): Rendered {
  const tool = name.slice(PREFIX.length);
  const value = result && !result.isError ? parseResult(result.text) : null;
  const items: Item[] = Array.isArray((value as { results?: unknown })?.results) ? (value as { results: Item[] }).results : [];
  if (result && !result.isError) learn(tool, input, items);
  const message = typeof value === "string" ? value : "";
  const failed = result?.isError
    ? clip(oneLine(result.text), 200)
    : SENT[tool] && result && !SENT[tool].test(message) ? clip(oneLine(message || result.text), 200) : null;
  // Чтение без списка в ответе: сервер ответил текстом («No messages found…» или ошибкой).
  const note = !failed && value !== null && !items.length && message ? ` — <i>${esc(clip(oneLine(message), 80))}</i>` : "";
  const count = value !== null && typeof value !== "string" ? String(items.length) : "?";
  const chat = chatHtml(input.chat_id);
  const query = str(input.query ?? input.search_query ?? input.username ?? input.contact_query);

  const card = (head: string, text?: unknown): Rendered => ({
    kind: "card",
    html: `${head}${failed ? `\n⚠️ <i>Не ушло: ${esc(failed)}</i>` : ""}${quote(text)}`,
  });
  const line = (body: string): Rendered => ({ kind: "line", html: `${body}${failed ? ` ⚠️ <i>${esc(clip(failed, 80))}</i>` : note}` });

  switch (tool) {
    case "send_message":
      return card(`✉️ → ${chat}`, input.message);
    case "reply_to_message":
      return card(`↩️ → ${chat}, ответ на ${messageHtml(input.chat_id, input.message_id)}`, input.text);
    case "edit_message":
      return card(`✏️ ${chat}, правка ${messageHtml(input.chat_id, input.message_id)}`, input.new_text);
    case "send_file":
      return card(`📎 → ${chat}: ${files(input.file_path)}`, input.caption);
    case "get_history":
    case "list_messages":
    case "get_messages":
    case "search_messages": {
      const filters = [query && `по «${esc(clip(query, 40))}»`, input.from_date && `с ${esc(str(input.from_date))}`, input.to_date && `по ${esc(str(input.to_date))}`];
      return line(`📥 ${chat}: ${count} сообщ.${filters.filter(Boolean).map((f) => " " + f).join("")}`);
    }
    case "get_message_context":
      return line(`📥 ${chat}: ${count} сообщ. вокруг ${messageHtml(input.chat_id, input.message_id)}`);
    case "download_media":
      return line(`⬇️ ${chat} ${messageHtml(input.chat_id, input.message_id)} → ${files(input.file_path)}`);
    case "press_inline_button":
      return line(`🔘 ${chat}: «${esc(str(input.button_text ?? `#${str(input.button_index)}`))}»`);
    case "list_inline_buttons":
      return line(`🔘 ${chat}: кнопок ${count}`);
    case "list_chats":
    case "get_chats":
      return line(`💬 Чаты: ${count}`);
    case "search_contacts":
    case "search_public_chats":
    case "search_global":
    case "get_direct_chat_by_contact":
      return line(`👤 «${esc(clip(query, 40))}»: ${items.length ? namesOf(items) : value ? "не найдено" : "?"}`);
    default:
      return line(`✈️ ${esc(tool)}${input.chat_id !== undefined ? " · " + chat : query ? ` «${esc(clip(query, 40))}»` : ""}`);
  }
}
