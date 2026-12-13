// Карточка AskUserQuestion: варианты кнопками, свой ответ — сообщением в тему. Один вопрос с одним
// выбором отвечается нажатием, иначе выбор копится до «Отправить».
import * as core from "../core/index.ts";
import { clip, sleep } from "../util.ts";
import type { Keyboard, Message } from "./api.ts";
import { esc } from "./html.ts";
import { sendScreen } from "./screen.ts";
import { editHtml, say } from "./send.ts";

interface Card {
  no: number;
  id: string;
  requestId: string;
  questions: core.Question[];
  // Выбранные метки или свой текст по каждому вопросу.
  picked: string[][];
  message: Message | null;
}

const cards = new Map<number, Card>();
let seq = 0;

const instant = (card: Card) => card.questions.length === 1 && !card.questions[0].multiSelect;

const activeCard = (id: string) => [...cards.values()].find((c) => c.id === id);

function questionHtml(card: Card, qi: number): string {
  const q = card.questions[qi];
  const head = q.header ? `<b>${esc(q.header)}</b>\n` : "";
  const options = q.options.map((o) => `• <b>${esc(o.label)}</b>${o.description ? ` — ${esc(o.description)}` : ""}`);
  const picked = card.picked[qi].length ? `\n→ <b>${esc(card.picked[qi].join(", "))}</b>` : "";
  return `${head}${esc(q.question)}${q.multiSelect ? " <i>(можно несколько)</i>" : ""}\n${options.join("\n")}${picked}`;
}

function cardHtml(card: Card): string {
  const body = card.questions.map((_, qi) => questionHtml(card, qi)).join("\n\n");
  return `❓ ${body}\n\n<i>Свой ответ — сообщением сюда.</i>`;
}

function keyboard(card: Card): Keyboard {
  const many = card.questions.length > 1;
  const rows: Keyboard["inline_keyboard"] = card.questions.flatMap((q, qi) =>
    q.options.map((o, oi) => [{
      text: clip(`${card.picked[qi].includes(o.label) ? "✅ " : ""}${many ? `${qi + 1} · ` : ""}${o.label}`, 40),
      callback_data: `q:${card.no}:${qi}:${oi}`,
    }]));
  const footer = [{ text: "🖥 В терминале", callback_data: `q:${card.no}:term` }];
  if (!instant(card)) footer.unshift({ text: "📨 Отправить", callback_data: `q:${card.no}:send` });
  rows.push(footer);
  return { inline_keyboard: rows };
}

// Итог карточки: вопросы с ответами или пометка, почему ответа нет.
async function close(card: Card, note: string | null): Promise<void> {
  cards.delete(card.no);
  if (!card.message) return;
  const lines = card.questions.map((q, qi) =>
    `❓ ${esc(q.header || q.question)}${card.picked[qi].length ? ` → <b>${esc(card.picked[qi].join(", "))}</b>` : ""}`);
  await editHtml(card.message, [...lines, ...(note ? [`<i>${esc(note)}</i>`] : [])].join("\n"));
}

async function submit(card: Card): Promise<string | null> {
  const answers: Record<string, string> = {};
  card.questions.forEach((q, qi) => {
    if (card.picked[qi].length) answers[q.question] = card.picked[qi].join(", ");
  });
  if (!Object.keys(answers).length) return "Ничего не выбрано";
  const accepted = core.answerQuestion(card.id, card.requestId, answers);
  await close(card, accepted ? null : "Вопрос уже закрыт");
  return null;
}

export async function showQuestion(id: string, requestId: string, questions: core.Question[]): Promise<void> {
  const card: Card = { no: ++seq, id, requestId, questions, picked: questions.map(() => []), message: null };
  cards.set(card.no, card);
  card.message = await say(id, cardHtml(card), { reply_markup: keyboard(card), notify: true });
}

export async function questionClosed(requestId: string): Promise<void> {
  const card = [...cards.values()].find((c) => c.requestId === requestId);
  if (card) await close(card, "Вопрос снят");
}

// Нажатие на карточке. Возвращает текст всплывающего ответа или null.
export async function onQuestionButton(id: string, no: number, action: string, option: string | undefined): Promise<string | null> {
  const card = cards.get(no);
  if (!card || card.id !== id) return "Вопрос уже закрыт";
  if (action === "send") return submit(card);
  if (action === "term") {
    core.answerQuestion(card.id, card.requestId, null);
    await close(card, "Отвечаю в терминале");
    await sleep(1500);
    await sendScreen(card.id);
    return null;
  }
  const qi = Number(action);
  const label = card.questions[qi]?.options[Number(option)]?.label;
  if (label === undefined) return "Нет такого варианта";
  const cur = card.picked[qi];
  if (card.questions[qi].multiSelect) card.picked[qi] = cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label];
  else card.picked[qi] = cur[0] === label ? [] : [label];
  if (instant(card)) return submit(card);
  if (card.message) await editHtml(card.message, cardHtml(card), { reply_markup: keyboard(card) });
  return null;
}

// Сообщение в тему, пока висит вопрос, — свой ответ на первый вопрос без выбора.
export async function answerByText(id: string, text: string): Promise<boolean> {
  const card = activeCard(id);
  if (!card || !text) return false;
  const qi = Math.max(0, card.picked.findIndex((p) => !p.length));
  card.picked[qi] = [text];
  if (card.picked.every((p) => p.length)) await submit(card);
  else if (card.message) await editHtml(card.message, cardHtml(card), { reply_markup: keyboard(card) });
  return true;
}
