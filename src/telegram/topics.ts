// Темы Telegram и их разговоры: новый claude в папке, прошлый разговор, уже запущенный claude.
import { groupFor, launchForChat, launchName } from "../groups.ts";
import { DEFAULT_CWD } from "../config.ts";
import * as core from "../core/index.ts";
import { errorMessage, oneLine, shortHome } from "../util.ts";
import { api } from "./api.ts";
import { code, esc } from "./html.ts";
import { isGeneral, isPrivate, makeId, parseId, tmuxName, where } from "./ids.ts";
import { announceStart } from "./notices.ts";
import { say, terminalButton } from "./send.ts";

// Разговор темы; создаётся при первом обращении.
export function conv(id: string): core.Conversation {
  return core.conversation(id) ?? core.createConversation(id, {
    cwd: DEFAULT_CWD, launch: launchForChat(parseId(id).chat), verbose: true, running: false, tmux: tmuxName(id),
  });
}

const topicName = (name: string) => oneLine(name).slice(0, 120) || "claude";

// Новая тема в том же чате, что и id.
export async function createTopic(fromId: string, name: string): Promise<string> {
  const { chat } = parseId(fromId);
  const created = await api<{ message_thread_id: number }>("createForumTopic", { chat_id: chat, name: topicName(name) });
  const id = makeId(chat, created.message_thread_id);
  conv(id);
  return id;
}

// В личке Telegram сам заводит тему из первого сообщения (например «/new»), и команда приходит уже из неё.
// Переименование такой темы клиент не показывает, поэтому пока claude в ней не было, разговор уходит
// в новую тему с нужным именем, а пустая удаляется.
export function isBlankPrivateTopic(id: string): boolean {
  const c = core.conversation(id);
  return isPrivate(id) && !isGeneral(id) && !c?.running && !c?.claudeSession;
}

// Имя темы по названию разговора claude; клиент показывает его только у тем, созданных ботом.
export async function renameTopic(id: string, name: string): Promise<void> {
  if (!parseId(id).thread) return;
  await api("editForumTopic", { ...where(id), name: topicName(name) });
}

export async function topicFor(fromId: string, name: string): Promise<string> {
  if (groupFor(parseId(fromId).chat)?.forum === false) return fromId;
  const id = await createTopic(fromId, name);
  if (isBlankPrivateTopic(fromId)) {
    await api("deleteForumTopic", where(fromId)).catch((e) => console.error(`[topic ${fromId}] не удалил пустую тему: ${errorMessage(e)}`));
    core.deleteConversation(fromId);
  }
  return id;
}

export async function openTopic(name: string, cwd: string, fromId: string): Promise<void> {
  const launch = launchForChat(parseId(fromId).chat);
  const id = await topicFor(fromId, name);
  Object.assign(conv(id), { cwd, launch, customLaunch: false });
  core.save();
  await core.start(id);
  await announceStart(id, `▶️ Запускаю ${launchName(launch)} в ${code(shortHome(cwd))}`);
}

export async function changeDir(id: string, cwd: string): Promise<void> {
  Object.assign(conv(id), { cwd, claudeSession: null, transcript: null });
  core.save();
  await core.start(id);
  await announceStart(id, `📂 ${code(shortHome(cwd))}, ${launchName(conv(id).launch)} перезапущен`);
}

export async function resumeInto(id: string, meta: core.SessionMeta): Promise<void> {
  const title = meta.title ?? meta.id;
  if (isGeneral(id) || isBlankPrivateTopic(id)) id = await topicFor(id, title);
  const c = conv(id);
  if (c.launch === "codex") {
    await say(id, "Для продолжения Codex используй /restart в его теме.");
    return;
  }
  Object.assign(c, { cwd: meta.cwd ?? c.cwd, claudeSession: meta.id });
  core.save();
  await core.start(id, { resume: meta.id });
  await announceStart(id, `↩️ Продолжаю «${esc(title.slice(0, 200))}» в ${code(shortHome(conv(id).cwd))}`);
}

export async function attachInto(id: string, pid: number): Promise<void> {
  const claude = core.runningClaude(pid);
  if (!claude) throw new Error("эта сессия уже завершилась");
  if (isGeneral(id) || isBlankPrivateTopic(id)) id = await topicFor(id, claude.title);
  conv(id);
  await core.attach(id, claude);
  await say(id,
    `🔗 Подключено к tmux ${code(claude.tmuxSession)}: «${esc(claude.title.slice(0, 200))}» в ${code(shortHome(claude.cwd))}. ` +
    "Сообщения отсюда уходят в эту сессию, /stop отвяжет тему, не останавливая claude.",
    terminalButton(claude.tmuxSession));
}

// Тему удалили в Telegram: бот забывает разговор, tmux-сессия с claude остаётся (её видно в панели и /attach).
export async function forgetTopic(id: string): Promise<void> {
  const c = core.conversation(id);
  if (!c) return;
  console.error(`[topic ${id}] темы больше нет, разговор забыт, tmux ${core.sessionName(c)} остаётся`);
  core.deleteConversation(id);
}
