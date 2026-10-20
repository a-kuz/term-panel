// Темы Telegram и их разговоры: новый claude в папке, прошлый разговор, уже запущенный claude.
import { DEFAULT_CWD, DEFAULT_LAUNCH } from "../config.ts";
import * as core from "../core/index.ts";
import { oneLine, shortHome } from "../util.ts";
import { api } from "./api.ts";
import { code, esc } from "./html.ts";
import { isGeneral, makeId, parseId, tmuxName } from "./ids.ts";
import { announceStart } from "./notices.ts";
import { say, terminalButton } from "./send.ts";

// Разговор темы; создаётся при первом обращении.
export function conv(id: string): core.Conversation {
  return core.conversation(id) ?? core.createConversation(id, {
    cwd: DEFAULT_CWD, launch: DEFAULT_LAUNCH, verbose: true, running: false, tmux: tmuxName(id),
  });
}

// Новая тема в том же чате, что и id.
export async function createTopic(fromId: string, name: string): Promise<string> {
  const { chat } = parseId(fromId);
  const created = await api<{ message_thread_id: number }>("createForumTopic", { chat_id: chat, name: oneLine(name).slice(0, 120) || "claude" });
  const id = makeId(chat, created.message_thread_id);
  conv(id);
  return id;
}

export async function openTopic(name: string, cwd: string, fromId: string): Promise<void> {
  const id = await createTopic(fromId, name);
  Object.assign(conv(id), { cwd, launch: isGeneral(fromId) ? DEFAULT_LAUNCH : conv(fromId).launch });
  core.save();
  await core.start(id);
  await announceStart(id, `▶️ Запускаю claude в ${code(shortHome(cwd))}`);
}

export async function changeDir(id: string, cwd: string): Promise<void> {
  Object.assign(conv(id), { cwd, claudeSession: null, transcript: null });
  core.save();
  await core.start(id);
  await announceStart(id, `📂 ${code(shortHome(cwd))}, claude перезапущен`);
}

export async function resumeInto(id: string, meta: core.SessionMeta): Promise<void> {
  const title = meta.title ?? meta.id;
  if (isGeneral(id)) id = await createTopic(id, title);
  Object.assign(conv(id), { cwd: meta.cwd ?? conv(id).cwd, claudeSession: meta.id });
  core.save();
  await core.start(id, { resume: meta.id });
  await announceStart(id, `↩️ Продолжаю «${esc(title.slice(0, 200))}» в ${code(shortHome(conv(id).cwd))}`);
}

export async function attachInto(id: string, pid: number): Promise<void> {
  const claude = core.runningClaude(pid);
  if (!claude) throw new Error("эта сессия уже завершилась");
  if (isGeneral(id)) id = await createTopic(id, claude.title);
  conv(id);
  await core.attach(id, claude);
  await say(id,
    `🔗 Подключено к tmux ${code(claude.tmuxSession)}: «${esc(claude.title.slice(0, 200))}» в ${code(shortHome(claude.cwd))}. ` +
    "Сообщения отсюда уходят в эту сессию, /stop отвяжет тему, не останавливая claude.",
    terminalButton(claude.tmuxSession));
}
