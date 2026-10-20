// Доставка хода в тему. В личке ход идёт черновиком sendMessageDraft: пока ответа нет, в нём строка
// статуса claude, потом черновик только дописывается снизу, а не влезающее в него уходит сообщениями.
// В группе черновиков нет: текст уходит сразу, инструменты ждут следующего текста или конца хода.
import { conversation, currentStatus, type Block } from "../core/index.ts";
import { errorMessage } from "../util.ts";
import { api } from "./api.ts";
import { esc } from "./html.ts";
import { isPrivate, where } from "./ids.ts";
import { say } from "./send.ts";
import { addBlock, consume, finish, isEmpty, newTurn, pack, type Packed, type Turn } from "./turn.ts";

const DRAFT_EVERY_MS = 300;

interface Stream {
  turn: Turn;
  draftId: number;
  // Последний показанный кадр черновика; пусто — черновика нет.
  frame: string;
  lastDraftAt: number;
}

const streams = new Map<string, Stream>();
// Темы, где sendMessageDraft не работает (Threaded Mode выключен): там ход идёт как в группе.
const noDraft = new Set<string>();

let draftSeq = Date.now() % 1_000_000_000;

function stream(id: string): Stream {
  let s = streams.get(id);
  if (!s) streams.set(id, (s = { turn: newTurn(), draftId: ++draftSeq, frame: "", lastDraftAt: 0 }));
  return s;
}

export const onTurnStart = (id: string) => void stream(id);

export function onBlock(id: string, block: Block): void {
  addBlock(stream(id).turn, block, conversation(id)?.verbose ?? true);
}

export const activeStreams = () => [...streams.keys()];

export async function flush(id: string, final: boolean): Promise<void> {
  const s = streams.get(id);
  if (!s) return;
  if (final) {
    streams.delete(id);
    finish(s.turn);
  }
  if (isPrivate(id) && !noDraft.has(id)) await flushDraft(id, s, final);
  else await flushPlain(id, s);
}

async function flushPlain(id: string, s: Stream): Promise<void> {
  const messages = pack(s.turn, { draft: false, open: false });
  for (const m of messages) await say(id, m.html);
  consume(s.turn, messages);
}

async function flushDraft(id: string, s: Stream, final: boolean): Promise<void> {
  const messages = pack(s.turn, { draft: false, open: true });
  if (final) return commit(id, s, messages);
  if (messages.length > 1) await commit(id, s, messages.slice(0, -1));
  if (Date.now() - s.lastDraftAt < DRAFT_EVERY_MS) return;
  if (isEmpty(s.turn)) {
    const status = await currentStatus(id);
    return pushDraft(id, s, `<i>${esc(status ?? "…")}</i>`);
  }
  const draft = pack(s.turn, { draft: true, open: true }).at(-1);
  if (draft) await pushDraft(id, s, draft.html);
}

async function commit(id: string, s: Stream, messages: Packed[]): Promise<void> {
  if (!messages.length) return;
  // Последний кадр черновика совпадает с первым сообщением, иначе клиент Telegram оставляет черновик висеть рядом с ним.
  if (s.frame) await pushDraft(id, s, messages[0].html);
  for (const m of messages) await say(id, m.html);
  consume(s.turn, messages);
  s.draftId = ++draftSeq;
  s.frame = "";
}

async function pushDraft(id: string, s: Stream, html: string): Promise<void> {
  if (html === s.frame) return;
  try {
    await api("sendMessageDraft", { ...where(id), draft_id: s.draftId, text: html, parse_mode: "HTML" });
    s.frame = html;
    s.lastDraftAt = Date.now();
  } catch (e) {
    console.error(`[draft ${id}] ${errorMessage(e)}; дальше без черновиков`);
    noDraft.add(id);
  }
}
