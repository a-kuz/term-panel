// Входящие сообщения и нажатия кнопок. Бот работает в группе CHAT_ID и в личке разрешённых пользователей.
import fs from "node:fs";
import path from "node:path";
import { RUN_DIR, telegram } from "../config.ts";
import * as core from "../core/index.ts";
import { errorMessage, sleep } from "../util.ts";
import { api, downloadFile, type CallbackQuery, type Chat, type Message, type Update } from "./api.ts";
import { onCommand } from "./commands.ts";
import { esc } from "./html.ts";
import { idOf, isGeneral } from "./ids.ts";
import { onDirButton } from "./pickers.ts";
import { answerByText, onQuestionButton } from "./questions.ts";
import { refreshScreen } from "./screen.ts";
import { say } from "./send.ts";
import { attachInto, conv, isBlankPrivateTopic, resumeInto, topicFor } from "./topics.ts";

const UPLOADS_DIR = path.join(RUN_DIR, "uploads");

const poll = core.channelState("telegram", { offset: 0 });

const allowedChat = (chat: Chat, userId: number | undefined) =>
  userId !== undefined && telegram.allowed.has(userId) && (chat.id === telegram.chatId || (chat.type === "private" && chat.id === userId));

// Вложение сохраняется в run/uploads/<id>/, claude получает путь к файлу.
async function saveAttachment(id: string, msg: Message): Promise<string | null> {
  const ref = msg.document ?? msg.video ?? msg.audio ?? msg.voice ?? msg.animation ?? msg.photo?.at(-1);
  if (!ref) return null;
  const file = await downloadFile(ref.file_id);
  const dir = path.join(UPLOADS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${Date.now()}-${(ref.file_name ?? path.basename(file.path)).replace(/[/\\]/g, "_")}`);
  fs.writeFileSync(dest, file.data);
  return dest;
}

async function onMessage(msg: Message): Promise<void> {
  if (!allowedChat(msg.chat, msg.from?.id)) return;
  let id = idOf(msg);
  const text = msg.text ?? msg.caption ?? "";

  const cmd = msg.text?.match(/^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (cmd) return onCommand(id, cmd[1].toLowerCase(), (cmd[2] ?? "").trim());

  let attachment: string | null;
  try {
    attachment = await saveAttachment(id, msg);
  } catch (e) {
    await say(id, `⚠️ Не скачал файл: ${esc(errorMessage(e))}`);
    return;
  }
  if (!text && !attachment) return;
  const input = attachment ? `${text}\n\n${attachment}`.trim() : text;
  if (await answerByText(id, input)) return;

  // Сообщение вне темы или в пустой теме личного чата — новая тема с claude в папке по умолчанию.
  if (isGeneral(id) || isBlankPrivateTopic(id)) id = await topicFor(id, text || "файл");
  conv(id);
  core.send(id, input);
}

async function onCallback(q: CallbackQuery): Promise<void> {
  const answer = (text?: string) => api("answerCallbackQuery", { callback_query_id: q.id, text }).catch(() => {});
  if (!q.message || !allowedChat(q.message.chat, q.from.id)) return void (await answer());
  const message = q.message;
  const [kind, a, b, c] = (q.data ?? "").split(":");
  try {
    switch (kind) {
      case "k":
        await core.pressKeys(a, [b]);
        await answer(b);
        await sleep(800);
        return await refreshScreen(a, message);
      case "s":
        await answer();
        return await refreshScreen(a, message);
      case "d":
      case "dp":
        return void (await answer((await onDirButton(message, a, kind === "dp")) ?? undefined));
      case "q":
        return void (await answer((await onQuestionButton(Number(a), b, c)) ?? undefined));
      case "a":
        await answer("Подключаю");
        return await attachInto(idOf(message), Number(a));
      case "r": {
        const meta = core.findSession(a);
        if (!meta) return void (await answer("Разговор не найден"));
        await answer("Запускаю");
        return await resumeInto(idOf(message), meta);
      }
      default:
        await answer();
    }
  } catch (e) {
    await answer(errorMessage(e).slice(0, 190));
  }
}

export async function pollUpdates(): Promise<never> {
  for (;;) {
    let updates: Update[];
    try {
      updates = await api<Update[]>("getUpdates", { offset: poll.offset, timeout: 50, allowed_updates: ["message", "callback_query"] });
    } catch (e) {
      console.error(`[poll] ${errorMessage(e)}`);
      await sleep(3000);
      continue;
    }
    for (const u of updates) {
      poll.offset = u.update_id + 1;
      core.save();
      try {
        if (u.message) await onMessage(u.message);
        else if (u.callback_query) await onCallback(u.callback_query);
      } catch (e) {
        console.error(`[update] ${e instanceof Error ? e.stack : e}`);
        const m = u.message ?? u.callback_query?.message;
        if (m) await say(idOf(m), `⚠️ ${esc(errorMessage(e))}`);
      }
    }
  }
}
