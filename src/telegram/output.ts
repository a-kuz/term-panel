// Доставка хода в тему. Новое сообщение даёт уведомление даже без звука, правка — нет, поэтому
// по ходу работы claude сообщения правятся, а новые уходят в конце хода. В личке живое сообщение —
// черновик sendMessageDraft (пока ответа нет, в нём строка статуса claude), не влезающее в него
// уходит следующими сообщениями. В группе ход виден правкой одного сообщения, текст ответа
// отправляется в конце хода. Картинки показываются сразу, все в одном сообщении хода.
import { conversation, currentStatus, type Block } from "../core/index.ts";
import { errorMessage } from "../util.ts";
import { imagePath, pdfPath } from "./tools.ts";
import { api, type Message } from "./api.ts";
import { code, esc } from "./html.ts";
import { isPrivate, where } from "./ids.ts";
import { editHtml, replaceImage, say, sendFiles, sendImage, sendImages, type Image, type SentImage } from "./send.ts";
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
  // Группа: одно сообщение хода, которое правится; в конце хода в нём остаются вызовы инструментов.
  single: boolean;
  activity: Message | null;
  activityFrame: string;
  // Картинка хода показывается сразу в одном сообщении, следующая заменяет её правкой; заменённые
  // уходят альбомом в конце хода.
  imageLive: SentImage | null;
  current: Image | null;
  replaced: Image[];
  // PDF, уже отправленные за ход: Read большого файла идёт частями.
  pdfs: Set<string>;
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
    streams.set(id, (s = { turn: newTurn(single), mode, draftId: ++draftSeq, live: null, frame: "", shownAt: 0, single, activity: null, activityFrame: "", imageLive: null, current: null, replaced: [], pdfs: new Set() }));
  }
  return s;
}

export function onTurnStart(id: string): void {
  stream(id);
}

// Заменённых картинок за ход в конце уходит не больше этого числа, последние.
const MAX_IMAGES = 20;

// Пути картинок, которые читает Read: подпись к изображению из результата.
const imageReads = new Map<string, string>();
const pdfReads = new Map<string, string>();

export function onBlock(id: string, block: Block): void {
  addBlock(stream(id).turn, block, conversation(id)?.verbose ?? true);
  if (block.kind === "tool") {
    const p = imagePath(block.name, block.input);
    if (p) imageReads.set(block.toolId, p);
    if (imageReads.size > 200) imageReads.delete(imageReads.keys().next().value!);
    const pdf = pdfPath(block.name, block.input);
    if (pdf) pdfReads.set(block.toolId, pdf);
    if (pdfReads.size > 200) pdfReads.delete(pdfReads.keys().next().value!);
  }
}

// PDF, прочитанный Read, уходит в чат файлом, как картинка.
export async function sendBlockPdf(id: string, block: Block): Promise<void> {
  if (block.kind !== "tool-result") return;
  const file = pdfReads.get(block.toolId);
  pdfReads.delete(block.toolId);
  if (!file || block.isError) return;
  const s = streams.get(id);
  if (s?.pdfs.has(file)) return;
  s?.pdfs.add(file);
  const result = await sendFiles(id, [file]);
  if (!result.startsWith("ok")) console.error(`[pdf ${id}] ${result}`);
}

// Изображения из результата инструмента: прочитанная Read картинка, скриншоты браузера.
export async function sendBlockImages(id: string, block: Block): Promise<void> {
  if (block.kind !== "tool-result" || !block.images.length) return;
  const file = imageReads.get(block.toolId);
  imageReads.delete(block.toolId);
  const caption = file ? code(file) : "";
  const s = streams.get(id);
  try {
    for (const [i, img] of block.images.entries()) {
      const image = { data: Buffer.from(img.data, "base64"), filename: `image-${i + 1}.${img.mediaType.split("/")[1] ?? "png"}`, caption };
      if (s) await showImage(id, s, image);
      else await sendImage(id, image);
    }
  } catch (e) {
    console.error(`[image ${id}] ${errorMessage(e)}`);
  }
}

// Новая картинка хода: первая — новым сообщением, следующие — правкой его же.
async function showImage(id: string, s: Stream, image: Image): Promise<void> {
  if (s.imageLive) {
    try {
      await replaceImage(s.imageLive, image);
      s.replaced.push(s.current!);
      s.replaced.splice(0, Math.max(0, s.replaced.length - MAX_IMAGES));
      s.current = image;
      return;
    } catch (e) {
      console.error(`[image ${id}] editMessageMedia: ${errorMessage(e)}; отправляю новым сообщением`);
    }
  }
  s.imageLive = await sendImage(id, image);
  s.current = image;
}

export const activeStreams = () => [...streams.keys()];
export const discardStream = (id: string) => streams.delete(id);

// Со звуком уходит только последнее сообщение хода (notify), остальные — без уведомления.
export async function flush(id: string, final: boolean, notify = final): Promise<void> {
  const s = streams.get(id);
  if (!s) return;
  if (final) {
    streams.delete(id);
    finish(s.turn, conversation(id)?.verbose ?? true);
    await sendImages(id, s.replaced);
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

const toolsQuote = (s: Stream, expandable: boolean) =>
  s.turn.tools.length ? `<blockquote${expandable ? " expandable" : ""}>${s.turn.tools.map((l) => l.html).join("\n")}</blockquote>` : "";

// Группа: по ходу работы в сообщении хода — хвост хода (текст и вызовы инструментов) или строка
// статуса claude. В конце хода в нём остаются только вызовы инструментов, а текст уходит новыми
// сообщениями, последнее — со звуком.
async function flushGroup(id: string, s: Stream, final: boolean, notify: boolean): Promise<void> {
  if (final) {
    const html = toolsQuote(s, true);
    if (s.activity && !html) await deleteMessage(s.activity);
    else if (s.activity && html !== s.activityFrame) await editHtml(s.activity, html);
    else if (!s.activity && html) await say(id, html);
    const texts = pack(s.turn, { draft: false, open: false });
    for (const [i, m] of texts.entries()) await say(id, m.html, { notify: notify && i === texts.length - 1 });
    return;
  }
  if (Date.now() - s.shownAt < EVERY_MS.edit) return;
  const html = isEmpty(s.turn)
    ? `<i>${esc((await currentStatus(id)) ?? "…")}</i>`
    : pack(s.turn, { draft: true, open: true }).at(-1)!.html;
  if (html === s.activityFrame) return;
  if (s.activity) await editHtml(s.activity, html);
  else s.activity = await say(id, html);
  s.activityFrame = html;
  s.shownAt = Date.now();
}
