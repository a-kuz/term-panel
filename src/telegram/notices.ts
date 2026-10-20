// Уведомление о запуске claude («Запускаю…», «Продолжаю…») дописывается до «готов», а не идёт
// отдельным сообщением.
import * as core from "../core/index.ts";
import type { Message } from "./api.ts";
import { code } from "./html.ts";
import { editHtml, say, terminalButton } from "./send.ts";

const starting = new Map<string, { message: Message; html: string }>();

export async function announceStart(id: string, html: string): Promise<void> {
  const message = await say(id, html);
  if (message) starting.set(id, { message, html });
}

export async function announceReady(id: string, readyHtml: string, sessionId: string): Promise<void> {
  const c = core.conversation(id);
  const button = c ? terminalButton(core.sessionName(c)) : {};
  const notice = starting.get(id);
  starting.delete(id);
  if (notice) await editHtml(notice.message, `${notice.html}\n✅ готов · ${code(sessionId)}`, button);
  else await say(id, readyHtml, button);
}
