// Что можно открыть в теме: новый claude в папке, прошлый разговор, уже запущенный claude.
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_LAUNCH, esc, shortHome, terminalButton } from "./config.js";
import { topic, rt, saveState, makeKey, parseKey, isGeneral } from "./state.js";
import { api, say } from "./telegram.js";
import { startSession, stopSession } from "./sessions.js";
import { findSession } from "./history.js";
import { readRegistry } from "./registry.js";

// Новая тема в том же чате, что и key.
export async function createTopic(key, name) {
  const { chat } = parseKey(key);
  const created = await api("createForumTopic", { chat_id: chat, name: name.replace(/\s+/g, " ").slice(0, 120) || "claude" });
  return makeKey(chat, created.message_thread_id);
}

export async function openTopic(name, cwd, fromKey) {
  const key = await createTopic(fromKey, name);
  Object.assign(topic(key), { cwd, launch: isGeneral(fromKey) ? DEFAULT_LAUNCH : topic(fromKey).launch });
  saveState();
  await startSession(key);
  await say(key, `▶️ Запускаю claude в <code>${esc(shortHome(cwd))}</code>`);
}

export async function changeDir(key, cwd) {
  const t = topic(key);
  Object.assign(t, { cwd, claudeSession: null, transcript: null });
  saveState();
  await startSession(key);
  await say(key, `📂 <code>${esc(shortHome(cwd))}</code>, claude перезапущен`);
}

export async function resumeInto(key, meta) {
  if (isGeneral(key)) key = await createTopic(key, meta.title);
  Object.assign(topic(key), { cwd: meta.cwd, claudeSession: meta.id });
  saveState();
  await startSession(key, { resume: meta.id });
  await say(key, `↩️ Продолжаю «${esc(meta.title.slice(0, 200))}» в <code>${esc(shortHome(meta.cwd))}</code>`);
}

export async function attachInto(key, pid) {
  const s = readRegistry(pid);
  if (!s) throw new Error("эта сессия уже завершилась");
  const meta = findSession(s.sessionId);
  const title = meta?.title || s.name || path.basename(s.cwd);
  if (isGeneral(key)) key = await createTopic(key, title);
  const t = topic(key);
  if (t.running) await stopSession(key);
  Object.assign(t, {
    attached: true, tmux: s.tmuxSession, pane: s.pane, pid: s.pid, cwd: s.cwd, running: true,
    claudeSession: s.sessionId, transcript: meta?.file ?? null, pos: meta ? fs.statSync(meta.file).size : 0,
  });
  saveState();
  rt(key).ready = true;
  await say(key, `🔗 Подключено к tmux <code>${esc(s.tmuxSession)}</code>: «${esc(title.slice(0, 200))}» в <code>${esc(shortHome(s.cwd))}</code>. Сообщения отсюда уходят в эту сессию, /stop отвяжет тему, не останавливая claude.`,
    terminalButton(s.tmuxSession));
}
