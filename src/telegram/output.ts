// Доставка хода в тему: ход идёт одним живым сообщением, которое только дописывается снизу, а не
// влезающее в него уходит следующими сообщениями. В личке живое сообщение — черновик
// sendMessageDraft (пока ответа нет, в нём строка статуса claude), в группе — обычное сообщение,
// которое правится editMessageText.
import { conversation, currentStatus, type Block } from "../core/index.ts";
import { errorMessage } from "../util.ts";
import { imagePath } from "./tools.ts";
import { api, type Message } from "./api.ts";
import { code, esc } from "./html.ts";
import { isPrivate, where } from "./ids.ts";
import { editHtml, replaceImage, say, sendImage, type SentImage } from "./send.ts";
import { addBlock, consume, finish, isEmpty, newTurn, pack, type Packed, type Turn } from "./turn.ts";

// Правки сообщений Telegram ограничивает строже черновиков.
const EVERY_MS = { draft: 300, edit: 1500 };

interface Stream {
  turn: Turn;
  mode: "draft" | "edit";
  draftId: number;
  // Живое сообщение в режиме edit.
  live: Message | null;
  // Последний показанный кадр; пусто — живого сообщения ещё нет.
  frame: string;
  shownAt: number;
  // Группа: одно сообщение хода с вызовами инструментов (правится), а текст ответа уходит новыми сообщениями.
  single: boolean;
  activity: Message | null;
  activityFrame: string;
  // Последний блок хода — текст: в группе он придерживается, пока не станет ясно, последний ли он.
  lastText: boolean;
}

const streams = new Map<string, Stream>();
// Темы, где sendMessageDraft не работает (Threaded Mode выключен).
const noDraft = new Set<string>();

let draftSeq = Date.now() % 1_000_000_000;

function stream(id: string): Stream {
  let s = streams.get(id);
  if (!s) {
    const mode = isPrivate(id) && !noDraft.has(id) ? "draft" : "edit";
    const single = !isPrivate(id);
    streams.set(id, (s = { turn: newTurn(single), mode, draftId: ++draftSeq, live: null, frame: "", shownAt: 0, single, activity: null, activityFrame: "", lastText: false }));
  }
  return s;
}

export function onTurnStart(id: string): void {
  stream(id);
  firstImage.delete(id);
}

// Группа: первая картинка хода. Следующие заменяют её правкой сообщения, а прежняя уходит отдельным сообщением без звука.
const firstImage = new Map<string, SentImage>();

// Пути картинок, которые читает Read: подпись к изображению из результата.
const imageReads = new Map<string, string>();

export function onBlock(id: string, block: Block): void {
  const s = stream(id);
  addBlock(s.turn, block, conversation(id)?.verbose ?? true);
  s.lastText = block.kind === "text";
  if (block.kind === "tool") {
    const p = imagePath(block.name, block.input);
    if (p) imageReads.set(block.toolId, p);
    if (imageReads.size > 200) imageReads.delete(imageReads.keys().next().value!);
  }
}

// Изображения из результата инструмента: прочитанная Read картинка, скриншоты браузера.
export async function sendBlockImages(id: string, block: Block): Promise<void> {
  if (block.kind !== "tool-result") return;
  const file = imageReads.get(block.toolId);
  imageReads.delete(block.toolId);
  const caption = file ? code(file) : "";
  try {
    for (const [i, img] of block.images.entries()) {
      const data = Buffer.from(img.data, "base64");
      const filename = `image-${i + 1}.${img.mediaType.split("/")[1] ?? "png"}`;
      const first = isPrivate(id) ? undefined : firstImage.get(id);
      if (!first) {
        const sent = await sendImage(id, data, filename, caption);
        if (sent && !isPrivate(id)) firstImage.set(id, sent);
        continue;
      }
      await sendImage(id, first.data, first.filename, first.caption);
      try {
        firstImage.set(id, await replaceImage(first, data, filename, caption));
      } catch (e) {
        console.error(`[image ${id}] editMessageMedia: ${errorMessage(e)}; отправляю без звука`);
        await sendImage(id, data, filename, caption);
      }
    }
  } catch (e) {
    console.error(`[image ${id}] ${errorMessage(e)}`);
  }
}

export const activeStreams = () => [...streams.keys()];

// Со звуком уходит только последнее сообщение хода (notify), остальные — без уведомления.
export async function flush(id: string, final: boolean, notify = final): Promise<void> {
  const s = streams.get(id);
  if (!s) return;
  if (final) {
    streams.delete(id);
    finish(s.turn, conversation(id)?.verbose ?? true);
  }
  if (s.single) return flushGroup(id, s, final, notify);
  const messages = pack(s.turn, { draft: false, open: true });
  if (final) return commit(id, s, messages, notify);
  if (messages.length > 1) await commit(id, s, messages.slice(0, -1));
  if (Date.now() - s.shownAt < EVERY_MS[s.mode]) return;
  if (isEmpty(s.turn)) {
    if (s.mode === "draft") await show(id, s, `<i>${esc((await currentStatus(id)) ?? "…")}</i>`);
    return;
  }
  const frame = pack(s.turn, { draft: true, open: true }).at(-1);
  if (frame) await show(id, s, frame.html);
}

// Готовые сообщения: живое получает первое из них, остальные уходят новыми. Последний кадр
// черновика тоже совпадает с первым сообщением, иначе клиент Telegram оставляет черновик висеть.
// notify: последнее сообщение со звуком, поэтому оно отправляется заново, а не правкой живого.
async function commit(id: string, s: Stream, messages: Packed[], notify = false): Promise<void> {
  if (!messages.length) return;
  let rest = messages;
  if (s.mode === "draft" && s.frame) await show(id, s, messages[0].html);
  if (s.mode === "edit" && s.live) {
    if (notify && messages.length === 1) await deleteMessage(s.live);
    else {
      await editHtml(s.live, messages[0].html);
      rest = messages.slice(1);
    }
  }
  for (const [i, m] of rest.entries()) await say(id, m.html, { notify: notify && i === rest.length - 1 });
  consume(s.turn, messages);
  s.draftId = ++draftSeq;
  s.live = null;
  s.frame = "";
}

async function show(id: string, s: Stream, html: string): Promise<void> {
  if (html === s.frame) return;
  if (s.mode === "draft") {
    try {
      await api("sendMessageDraft", { ...where(id), draft_id: s.draftId, text: html, parse_mode: "HTML" });
    } catch (e) {
      console.error(`[draft ${id}] ${errorMessage(e)}; дальше правкой сообщения`);
      noDraft.add(id);
      s.mode = "edit";
      return;
    }
  } else if (s.live) {
    await editHtml(s.live, html);
  } else {
    s.live = await say(id, html);
  }
  s.frame = html;
  s.shownAt = Date.now();
}

const deleteMessage = (m: Message) => api("deleteMessage", { chat_id: m.chat.id, message_id: m.message_id }).catch(() => {});

// Группа: текст ответа уходит новыми сообщениями, вызовы инструментов правят одно сообщение,
// созданное в начале хода (пока вызовов нет, в нём строка статуса claude). Текст, после которого
// ещё ничего не пришло, ждёт следующего блока или конца хода: последнее сообщение хода идёт со звуком.
async function flushGroup(id: string, s: Stream, final: boolean, notify: boolean): Promise<void> {
  const packed = pack(s.turn, { draft: false, open: false });
  const texts = final || !s.lastText ? packed : packed.slice(0, -1);
  for (const [i, m] of texts.entries()) await say(id, m.html, { notify: final && notify && i === texts.length - 1 });
  consume(s.turn, texts);
  if (!final && Date.now() - s.shownAt < EVERY_MS.edit) return;
  const html = s.turn.tools.length
    ? `<blockquote${final ? " expandable" : ""}>${s.turn.tools.map((l) => l.html).join("\n")}</blockquote>`
    : final ? "" : `<i>${esc((await currentStatus(id)) ?? "…")}</i>`;
  if (!html) {
    if (s.activity) await deleteMessage(s.activity);
    return;
  }
  if (html === s.activityFrame) return;
  if (s.activity) await editHtml(s.activity, html);
  else s.activity = await say(id, html);
  s.activityFrame = html;
  s.shownAt = Date.now();
}
