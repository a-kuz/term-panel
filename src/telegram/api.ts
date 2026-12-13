// Bot API: вызов методов с повтором при сетевой ошибке и 429.
import { telegram } from "../config.ts";
import { sleep } from "../util.ts";

export interface Chat {
  id: number;
  title?: string;
  is_forum?: boolean;
  type: string;
}

export interface FileRef {
  file_id: string;
  file_name?: string;
}

export interface Message {
  message_id: number;
  chat: Chat;
  from?: { id: number };
  message_thread_id?: number;
  is_topic_message?: boolean;
  text?: string;
  caption?: string;
  document?: FileRef;
  video?: FileRef;
  audio?: FileRef;
  voice?: FileRef;
  animation?: FileRef;
  photo?: FileRef[];
}

export interface CallbackQuery {
  id: string;
  from: { id: number };
  message?: Message;
  data?: string;
}

export interface Update {
  update_id: number;
  message?: Message;
  my_chat_member?: { chat: Chat; from: { id: number }; new_chat_member: { status: string } };
  callback_query?: CallbackQuery;
}

export type Button = { text: string; callback_data: string } | { text: string; url: string };
export type Keyboard = { inline_keyboard: Button[][] };

export class TelegramError extends Error {
  description: string;
  constructor(method: string, description: string) {
    super(`${method}: ${description}`);
    this.description = description;
  }
}

interface Reply<T> {
  ok: boolean;
  result: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export async function api<T = unknown>(method: string, params: object = {}, attempt = 0): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${telegram.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(method === "getUpdates" ? 70_000 : 30_000),
    });
  } catch (e) {
    if (attempt < 3 && method !== "getUpdates") {
      await sleep(2000);
      return api(method, params, attempt + 1);
    }
    throw e;
  }
  const data = (await res.json()) as Reply<T>;
  if (data.ok) return data.result;
  if (data.error_code === 429 && attempt < 5) {
    await sleep(((data.parameters?.retry_after ?? 3) + 1) * 1000);
    return api(method, params, attempt + 1);
  }
  throw new TelegramError(method, data.description ?? `error ${data.error_code}`);
}

export interface UploadFile {
  field: string;
  filename: string;
  data: Buffer;
}

// Метод с файлами: multipart, каждый файл в своём поле.
export async function upload<T = unknown>(method: string, params: Record<string, unknown>, files: UploadFile[], timeoutMs = 60_000): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
  for (const f of files) form.append(f.field, new Blob([new Uint8Array(f.data)]), f.filename);
  const res = await fetch(`https://api.telegram.org/bot${telegram.token}/${method}`, { method: "POST", body: form, signal: AbortSignal.timeout(timeoutMs) });
  const reply = (await res.json()) as Reply<T>;
  if (reply.ok) return reply.result;
  throw new TelegramError(method, reply.description ?? `error ${reply.error_code}`);
}

export async function downloadFile(fileId: string): Promise<{ path: string; data: Buffer }> {
  const file = await api<{ file_path: string }>("getFile", { file_id: fileId });
  const res = await fetch(`https://api.telegram.org/file/bot${telegram.token}/${file.file_path}`);
  if (!res.ok) throw new Error(`download ${res.status}`);
  return { path: file.file_path, data: Buffer.from(await res.arrayBuffer()) };
}
