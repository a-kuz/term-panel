// Что можно открыть в теме: новый claude в папке, прошлый разговор, уже запущенный claude.
import fs from "node:fs";
import path from "node:path";
import { CHAT_ID, DEFAULT_LAUNCH, esc, shortHome, terminalButton } from "./config.js";
import { topic, rt, saveState } from "./state.js";
import { api, say } from "./telegram.js";
import { startSession, stopSession } from "./sessions.js";
import { findSession } from "./history.js";
import { readRegistry } from "./registry.js";

export async function createTopic(name) {
  const created = await api("createForumTopic", { chat_id: CHAT_ID, name: name.replace(/\s+/g, " ").slice(0, 120) || "claude" });
  return String(created.message_thread_id);
}

export async function openTopic(name, cwd, fromThread) {
  const thread = await createTopic(name);
  Object.assign(topic(thread), { cwd, launch: fromThread ? topic(fromThread).launch : DEFAULT_LAUNCH });
  saveState();
  await startSession(thread);
  await say(thread, `▶️ Запускаю claude в <code>${esc(shortHome(cwd))}</code>`);
}

export async function changeDir(thread, cwd) {
  const t = topic(thread);
  Object.assign(t, { cwd, claudeSession: null, transcript: null });
  saveState();
  await startSession(thread);
  await say(thread, `📂 <code>${esc(shortHome(cwd))}</code>, claude перезапущен`);
}

export async function resumeInto(thread, meta) {
  thread ??= await createTopic(meta.title);
  Object.assign(topic(thread), { cwd: meta.cwd, claudeSession: meta.id });
  saveState();
  await startSession(thread, { resume: meta.id });
  await say(thread, `↩️ Продолжаю «${esc(meta.title.slice(0, 200))}» в <code>${esc(shortHome(meta.cwd))}</code>`);
}

export async function attachInto(thread, pid) {
  const s = readRegistry(pid);
  if (!s) throw new Error("эта сессия уже завершилась");
  const meta = findSession(s.sessionId);
  const title = meta?.title || s.name || path.basename(s.cwd);
  thread ??= await createTopic(title);
  const t = topic(thread);
  if (t.running) await stopSession(thread);
  Object.assign(t, {
    attached: true, tmux: s.tmuxSession, pane: s.pane, pid: s.pid, cwd: s.cwd, running: true,
    claudeSession: s.sessionId, transcript: meta?.file ?? null, pos: meta ? fs.statSync(meta.file).size : 0,
  });
  saveState();
  rt(thread).ready = true;
  await say(thread, `🔗 Подключено к tmux <code>${esc(s.tmuxSession)}</code>: «${esc(title.slice(0, 200))}» в <code>${esc(shortHome(s.cwd))}</code>. Сообщения отсюда уходят в эту сессию, /stop отвяжет тему, не останавливая claude.`,
    terminalButton(s.tmuxSession));
}
