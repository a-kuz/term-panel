// Снимок терминала с кнопками: пункты меню claude (1. 2. …) и навигация.
import { esc, panelLink } from "./config.js";
import { sessionName, paneTarget } from "./state.js";
import { api, say } from "./telegram.js";
import { hasSession, capture } from "./tmux.js";

function screenKeyboard(key, screen) {
  const rows = [];
  const options = [];
  for (const line of screen.split("\n").slice(-25)) {
    const m = line.match(/^\s*(?:[❯›>]\s*)?(\d)\.\s+(.+?)\s*$/);
    if (m && !options.some((o) => o.n === m[1])) options.push({ n: m[1], label: m[2] });
  }
  for (const o of options) {
    const label = `${o.n}. ${o.label.replace(/\s{2,}/g, " · ")}`;
    rows.push([{ text: label.length > 40 ? label.slice(0, 39) + "…" : label, callback_data: `k:${key}:${o.n}` }]);
  }
  rows.push([
    { text: "↑", callback_data: `k:${key}:Up` },
    { text: "↓", callback_data: `k:${key}:Down` },
    { text: "⏎", callback_data: `k:${key}:Enter` },
    { text: "Esc", callback_data: `k:${key}:Escape` },
    { text: "🔄", callback_data: `s:${key}` },
  ]);
  const link = panelLink(sessionName(key));
  if (link) rows.push([{ text: "🖥 Терминал", url: link }]);
  return { inline_keyboard: rows };
}

function screenHtml(screen, title) {
  const body = screen.length > 3500 ? screen.slice(-3500) : screen;
  return `${title ? esc(title) + "\n" : ""}<pre>${esc(body || "(пусто)")}</pre>`;
}

export async function sendScreen(key, title) {
  if (!(await hasSession(sessionName(key)))) return say(key, "Сессии нет. Напиши что-нибудь или /open, чтобы запустить claude.");
  const screen = await capture(paneTarget(key));
  return say(key, screenHtml(screen, title), { reply_markup: screenKeyboard(key, screen) });
}

export async function refreshScreen(key, message) {
  if (!(await hasSession(sessionName(key)))) return;
  const screen = await capture(paneTarget(key));
  await api("editMessageText", {
    chat_id: message.chat.id, message_id: message.message_id, text: screenHtml(screen), parse_mode: "HTML",
    reply_markup: screenKeyboard(key, screen),
  }).catch((e) => { if (!/not modified/.test(e.message)) console.error(`[screen] ${e.message}`); });
}
