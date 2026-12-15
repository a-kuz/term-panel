// Сообщения и кнопки принимаются только от разрешённых пользователей.
import fs from "node:fs";
import path from "node:path";
import { allowedChat, groupFor, rememberChat } from "../groups.ts";
import { RUN_DIR, telegram } from "../config.ts";
import * as core from "../core/index.ts";
import { errorMessage, sleep } from "../util.ts";
import { api, downloadFile, type CallbackQuery, type Message, type Update } from "./api.ts";
import { onCommand } from "./commands.ts";
import { esc } from "./html.ts";
import { idOf, isCoordinator, isGeneral } from "./ids.ts";
import { onDirButton } from "./pickers.ts";
import { answerByText, onQuestionButton } from "./questions.ts";
import { refreshScreen } from "./screen.ts";
import { say } from "./send.ts";
import { attachInto, conv, isBlankPrivateTopic, resumeInto, topicFor } from "./topics.ts";

const UPLOADS_DIR = path.join(RUN_DIR, "uploads");

const poll = core.channelState("telegram", { offset: 0 });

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

export function attachmentPrompt(text: string, file: string | null, photo: boolean, launch: string): string {
  if (!file) return text;
  if (launch === "au" && (photo || /\.(png|jpe?g|webp|gif|bmp|heic|avif)$/i.test(file))) {
    // Путь отдельной строкой Claude Code автоматически преобразует в блок изображения.
    return `${text}\n\nИзображение Telegram. Не вызывай Read для картинки. Используй ki2 для просмотра файла ${JSON.stringify(file)}.`.trim();
  }
  return `${text}\n\n${file}`.trim();
}

async function onMessage(msg: Message): Promise<void> {
  if (msg.chat.id < 0 && msg.from && telegram.allowed.has(msg.from.id)
    && msg.text?.split("@")[0] === "/connect") {
    rememberChat(msg.chat, true);
    const group = groupFor(msg.chat.id);
    await say(idOf(msg), group?.enabled
      ? "Группа уже подключена. Модель новых тем видна в /status."
      : "Группа добавлена в список. Выбери модель в админке и подключи группу.");
    return;
  }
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
  if (await answerByText(id, attachment ? [text, attachment].join("\n\n").trim() : text)) return;

  // Сообщение вне темы или в пустой теме личного чата — новая тема с claude в папке группы.
  // В группе с координатором General — его разговор.
  if ((isGeneral(id) && !isCoordinator(id)) || isBlankPrivateTopic(id)) id = await topicFor(id, text || "файл");
  const c = conv(id);
  const launch = c.running ? c.activeLaunch ?? c.launch : c.launch;
  core.send(id, attachmentPrompt(text, attachment, !!msg.photo?.length, c.attached ? "" : launch));
}

async function onCallback(q: CallbackQuery): Promise<void> {
  const answer = (text?: string) => api("answerCallbackQuery", { callback_query_id: q.id, text }).catch(() => {});
  if (!q.message || !allowedChat(q.message.chat, q.from.id)) return void (await answer());
  const message = q.message;
  const [kind, a, b, c] = (q.data ?? "").split(":");
  if ((kind === "k" || kind === "s") && a !== idOf(message)) return void (await answer("Кнопка другой темы"));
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
        return void (await answer((await onQuestionButton(idOf(message), Number(a), b, c)) ?? undefined));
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
      updates = await api<Update[]>("getUpdates", { offset: poll.offset, timeout: 50, allowed_updates: ["message", "callback_query", "my_chat_member"] });
    } catch (e) {
      console.error(`[poll] ${errorMessage(e)}`);
      await sleep(3000);
      continue;
    }
    for (const u of updates) {
      poll.offset = u.update_id + 1;
      core.save();
      try {
        if (u.my_chat_member) {
          const { chat, from, new_chat_member } = u.my_chat_member;
          const present = ["member", "administrator"].includes(new_chat_member.status);
          if (!present || telegram.allowed.has(from.id)) rememberChat(chat, present);
        } else if (u.message) await onMessage(u.message);
        else if (u.callback_query) await onCallback(u.callback_query);
      } catch (e) {
        console.error(`[update] ${e instanceof Error ? e.stack : e}`);
        const m = u.message ?? u.callback_query?.message;
        if (m && allowedChat(m.chat, u.message?.from?.id ?? u.callback_query?.from.id)) await say(idOf(m), `⚠️ ${esc(errorMessage(e))}`);
      }
    }
  }
}
