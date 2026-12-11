// Снимок терминала с кнопками: пункты меню claude (1. 2. …) и навигация.
import { conversation, menuOptions, screen, sessionName } from "../core/index.ts";
import { clip } from "../util.ts";
import type { Keyboard, Message } from "./api.ts";
import { esc } from "./html.ts";
import { editHtml, say, terminalRow } from "./send.ts";

function keyboard(id: string, text: string): Keyboard {
  const key = (label: string, k: string) => ({ text: label, callback_data: `k:${id}:${k}` });
  const c = conversation(id);
  return {
    inline_keyboard: [
      ...menuOptions(text).map((o) => [key(clip(`${o.n}. ${o.label}`, 40), o.n)]),
      [key("↑", "Up"), key("↓", "Down"), key("⏎", "Enter"), key("Esc", "Escape"), { text: "🔄", callback_data: `s:${id}` }],
      ...(c ? terminalRow(sessionName(c)) : []),
    ],
  };
}

function screenHtml(text: string, title?: string): string {
  const body = text.length > 3500 ? text.slice(-3500) : text;
  return `${title ? esc(title) + "\n" : ""}<pre>${esc(body || "(пусто)")}</pre>`;
}

export async function sendScreen(id: string, title?: string, notify = false): Promise<void> {
  const text = await screen(id);
  if (text === null) {
    await say(id, "Сессии нет. Напиши что-нибудь или /open, чтобы запустить claude.");
    return;
  }
  await say(id, screenHtml(text, title), { reply_markup: keyboard(id, text), notify });
}

export async function refreshScreen(id: string, message: Message): Promise<void> {
  const text = await screen(id);
  if (text !== null) await editHtml(message, screenHtml(text), { reply_markup: keyboard(id, text) });
}
