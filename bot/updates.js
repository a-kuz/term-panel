// Входящие сообщения и нажатия кнопок.
import fs from "node:fs";
import path from "node:path";
import { TOKEN, CHAT_ID, ALLOWED, UPLOADS_DIR, esc, sleep } from "./config.js";
import { state, topic, saveState } from "./state.js";
import { api, say, threadOf } from "./telegram.js";
import { sendKeys } from "./tmux.js";
import { queueInput } from "./sessions.js";
import { refreshScreen } from "./screen.js";
import { findSession } from "./history.js";
import { createTopic, resumeInto, attachInto } from "./topics.js";
import { onDirButton } from "./pickers.js";
import { onCommand } from "./commands.js";

async function downloadAttachment(folder, msg) {
  const doc = msg.document || msg.video || msg.audio || msg.voice || msg.animation || (msg.photo && msg.photo[msg.photo.length - 1]);
  if (!doc) return null;
  const file = await api("getFile", { file_id: doc.file_id });
  const res = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${file.file_path}`);
  if (!res.ok) throw new Error(`download ${res.status}`);
  const dir = path.join(UPLOADS_DIR, folder);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${Date.now()}-${(doc.file_name || path.basename(file.file_path)).replace(/[/\\]/g, "_")}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

async function onMessage(msg) {
  if (msg.chat.id !== CHAT_ID) {
    if (msg.chat.type === "private" && ALLOWED.has(msg.from?.id)) {
      await api("sendMessage", { chat_id: msg.chat.id, text: "Я работаю в группе «Claude Laptop»: там каждая тема — отдельная сессия." });
    }
    return;
  }
  if (!ALLOWED.has(msg.from?.id)) return;
  let thread = threadOf(msg);
  const text = msg.text ?? msg.caption ?? "";

  const cmd = msg.text?.match(/^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (cmd) return onCommand(thread, cmd[1].toLowerCase(), (cmd[2] || "").trim());

  let attachment = null;
  try { attachment = await downloadAttachment(thread ?? "general", msg); }
  catch (e) { return say(thread, `⚠️ Не скачал файл: ${esc(e.message)}`); }
  if (!text && !attachment) return;

  // Сообщение в General — новая тема с claude в папке по умолчанию.
  if (!thread) {
    thread = await createTopic(text || "файл");
    topic(thread);
  }
  queueInput(thread, attachment ? `${text}\n\n${attachment}`.trim() : text);
}

async function onCallback(q) {
  if (!ALLOWED.has(q.from.id)) return api("answerCallbackQuery", { callback_query_id: q.id });
  const [kind, a, b] = q.data.split(":");
  const answer = (text) => api("answerCallbackQuery", { callback_query_id: q.id, text }).catch(() => {});
  try {
    switch (kind) {
      case "k":
        await sendKeys(a, [b]);
        await answer(b);
        await sleep(800);
        return refreshScreen(a, q.message);
      case "s":
        await answer();
        return refreshScreen(a, q.message);
      case "d":
      case "dp":
        return answer((await onDirButton(q.message, a, kind === "dp")) ?? undefined);
      case "a":
        await answer("Подключаю");
        return attachInto(threadOf(q.message), a);
      case "r": {
        const meta = findSession(a);
        if (!meta) return answer("Разговор не найден");
        await answer("Запускаю");
        return resumeInto(threadOf(q.message), meta);
      }
      default:
        return answer();
    }
  } catch (e) {
    await answer(e.message.slice(0, 190));
  }
}

export async function pollUpdates() {
  for (;;) {
    let updates;
    try {
      updates = await api("getUpdates", { offset: state.offset, timeout: 50, allowed_updates: ["message", "callback_query"] });
    } catch (e) {
      console.error(`[poll] ${e.message}`);
      await sleep(3000);
      continue;
    }
    for (const u of updates) {
      state.offset = u.update_id + 1;
      saveState();
      try {
        if (u.message) await onMessage(u.message);
        else if (u.callback_query) await onCallback(u.callback_query);
      } catch (e) {
        console.error(`[update] ${e.stack}`);
        const m = u.message || u.callback_query?.message;
        if (m) say(threadOf(m), `⚠️ ${esc(e.message)}`);
      }
    }
  }
}
