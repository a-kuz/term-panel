// Темы Telegram и их разговоры: новый claude в папке, прошлый разговор, уже запущенный claude.
import path from "node:path";
import { boundDir, cwdForChat, groupFor, launchForChat, launchName, readGroups } from "../groups.ts";
import * as core from "../core/index.ts";
import { errorMessage, oneLine, shortHome } from "../util.ts";
import { api } from "./api.ts";
import { code, esc } from "./html.ts";
import { isCoordinator, isGeneral, isPrivate, makeId, parseId, where } from "./ids.ts";
import { announceStart } from "./notices.ts";
import { say, terminalButton } from "./send.ts";

// Сессия rex группы: по папке группы, иначе по названию; личка — одна сессия.
export function spaceFor(chat: number): string {
  if (chat > 0) return "Telegram";
  const dir = boundDir(chat);
  return dir ? path.basename(dir) : (groupFor(chat)?.title ?? String(chat));
}

// Разговор темы; создаётся при первом обращении.
export function conv(id: string): core.Conversation {
  const { chat } = parseId(id);
  const c = core.conversation(id);
  if (c) {
    c.space ??= spaceFor(chat);
    return c;
  }
  return core.createConversation(id, {
    space: spaceFor(chat),
    cwd: cwdForChat(chat), launch: launchForChat(chat), verbose: true, running: false,
    ...(isCoordinator(id) ? { coordinator: `Координатор ${groupFor(chat)!.title}` } : {}),
  });
}

// Координатор группы, у которого ещё не было разговора. Остановленный через /stop не запускается.
export async function startCoordinators(): Promise<void> {
  for (const g of readGroups()) {
    const id = makeId(g.chatId, 0);
    if (!g.enabled || !isCoordinator(id) || core.conversation(id)) continue;
    const c = conv(id);
    await core.start(id);
    await announceStart(id, `🧭 ${esc(c.coordinator!)} · ${code(shortHome(c.cwd))}`);
  }
}

const COORDINATOR_RESTARTED = "Сессия координатора перезапущена ботом. Проверь таймеры (CronList) и темы с незакрытыми задачами, продолжай работу.";
const revived = new Map<string, number>();

// Завершившийся координатор продолжает свой разговор. Второе завершение за минуту — поломка запуска,
// дальше ждём сообщения пользователя.
// После перезапуска сервера rex координатор продолжает разговор, но фоновые задачи и таймеры сессии пропали.
export function remindCoordinator(id: string): void {
  if (isCoordinator(id)) core.send(id, COORDINATOR_RESTARTED);
}

export async function reviveCoordinator(id: string): Promise<boolean> {
  if (!isCoordinator(id) || Date.now() - (revived.get(id) ?? 0) < 60_000) return false;
  revived.set(id, Date.now());
  await core.restart(id);
  await announceStart(id, `🔁 ${esc(conv(id).coordinator ?? "Координатор")} завершился, продолжаю разговор`);
  core.send(id, COORDINATOR_RESTARTED);
  return true;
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

// task — первое сообщение нового разговора. Сессия claude называется как тема.
export async function openTopic(name: string, cwd: string, fromId: string, task = ""): Promise<string> {
  const launch = launchForChat(parseId(fromId).chat);
  const id = await topicFor(fromId, name);
  Object.assign(conv(id), { cwd, launch, customLaunch: false, name: topicName(name) });
  core.save();
  await core.start(id);
  await announceStart(id, `▶️ Запускаю ${launchName(launch)} в ${code(shortHome(cwd))}`);
  if (task) {
    await say(id, `<blockquote expandable>${esc(task)}</blockquote>`);
    core.send(id, task);
  }
  if (isCoordinator(fromId)) {
    const { chat, thread } = parseId(id);
    await say(fromId, `🧵 <a href="https://t.me/c/${String(chat).replace(/^-100/, "")}/${thread}">${esc(name)}</a> · тема ${code(String(thread))}`);
  }
  return id;
}

// Тему просит открыть claude (cc-plugin/new-topic). Ответ — строка для него.
export async function openTopicFor(fromId: string, title: string, task: string): Promise<string> {
  const { chat } = parseId(fromId);
  if (isPrivate(fromId) || groupFor(chat)?.forum === false) return "new-topic: в этом чате нет тем";
  if (!task.trim()) return "new-topic: задача пустая, передайте её через stdin";
  const id = await openTopic(title, conv(fromId).cwd, fromId, task.trim());
  return `ok: открыта тема ${parseId(id).thread}, сессия claude «${conv(id).name}» получила задачу`;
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
  const claude = await core.runningClaude(pid);
  if (!claude) throw new Error("эта сессия уже завершилась");
  if (isGeneral(id) || isBlankPrivateTopic(id)) id = await topicFor(id, claude.title);
  conv(id);
  await core.attach(id, claude);
  await say(id,
    `🔗 Подключено: «${esc(claude.title.slice(0, 200))}» в ${code(shortHome(claude.cwd))}. ` +
    "Сообщения отсюда уходят в эту сессию, /stop отвяжет тему, не останавливая claude.",
    terminalButton(core.sessionName(conv(id))));
}

// Тему удалили в Telegram: бот забывает разговор, вкладка rex с claude остаётся.
export async function forgetTopic(id: string): Promise<void> {
  const c = core.conversation(id);
  if (!c) return;
  console.error(`[topic ${id}] темы больше нет, разговор забыт, вкладка rex «${core.sessionName(c)}» остаётся`);
  core.deleteConversation(id);
}
