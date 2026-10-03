import { TOKEN, sleep } from "./config.js";
import { makeKey, parseKey } from "./state.js";

export async function api(method, params = {}, attempt = 0) {
  let res;
  try {
    res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(method === "getUpdates" ? 70_000 : 30_000),
    });
  } catch (e) {
    if (attempt < 3 && method !== "getUpdates") { await sleep(2000); return api(method, params, attempt + 1); }
    throw e;
  }
  const data = await res.json();
  if (data.ok) return data.result;
  if (data.error_code === 429 && attempt < 5) {
    await sleep(((data.parameters?.retry_after ?? 3) + 1) * 1000);
    return api(method, params, attempt + 1);
  }
  const err = new Error(`${method}: ${data.description}`);
  err.description = data.description;
  throw err;
}

export const stripHtml = (html) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// chat_id и message_thread_id темы.
export function where(key) {
  const { chat, thread } = parseKey(key);
  return thread ? { chat_id: chat, message_thread_id: thread } : { chat_id: chat };
}

// Отправка в тему: HTML, при ошибке разметки — тем же текстом без неё.
export async function sendHtml(key, html, extra = {}) {
  const params = { ...where(key), text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra };
  try {
    return await api("sendMessage", params);
  } catch (e) {
    if (!/parse entities|can't find end/i.test(e.description || "")) throw e;
    delete params.parse_mode;
    params.text = stripHtml(html);
    return api("sendMessage", params);
  }
}

export const say = (key, html, extra) => sendHtml(key, html, extra).catch((e) => console.error(`[send] ${e.message}`));

export const typing = (key) => api("sendChatAction", { ...where(key), action: "typing" }).catch(() => {});

// В группе message_thread_id бывает и у ответа в General, тема — только при is_topic_message.
export const keyOf = (message) =>
  makeKey(message.chat.id, message.is_topic_message || message.chat.type === "private" ? message.message_thread_id : 0);
