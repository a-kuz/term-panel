// Периодика: события хуков и транскрипты раз в секунду, живость сессий и «печатает» — реже.
import fs from "node:fs";
import { state, rt, saveState, sessionName } from "./state.js";
import { say, typing } from "./telegram.js";
import { hasSession } from "./tmux.js";
import { stopSession } from "./sessions.js";
import { readEvents } from "./events.js";
import { readTranscript, flushOutbox } from "./transcript.js";
import { findSession } from "./history.js";
import { readRegistry, pidAlive } from "./registry.js";

export function tick() {
  try { readEvents(); } catch (e) { console.error(`[events] ${e.message}`); }
  for (const thread of Object.keys(state.topics)) {
    try { readTranscript(thread); } catch (e) { console.error(`[transcript ${thread}] ${e.message}`); }
    flushOutbox(thread).catch((e) => console.error(`[outbox] ${e.message}`));
  }
}

async function finish(thread, text) {
  readTranscript(thread);
  await flushOutbox(thread);
  say(thread, text);
}

// У подключённой сессии нет хуков бота: статус и смену разговора (/clear) берём из реестра claude.
async function watchAttached(thread, t) {
  const s = readRegistry(t.pid);
  if (s) {
    if (s.sessionId !== t.claudeSession) {
      const meta = findSession(s.sessionId);
      Object.assign(t, { claudeSession: s.sessionId, transcript: meta?.file ?? null, pos: meta ? fs.statSync(meta.file).size : 0 });
      saveState();
    }
    if (s.status === "busy") typing(thread);
    return;
  }
  // Реестр мог читаться в момент перезаписи: отвязываем, только если процесса нет.
  if (pidAlive(t.pid)) return;
  await stopSession(thread);
  await finish(thread, "⏹ Подключённый claude завершился. Напиши что-нибудь — продолжу этот разговор в новой сессии.");
}

async function watchOwn(thread, t) {
  const r = rt(thread);
  if (await hasSession(sessionName(thread))) {
    if (r.busySince && Date.now() - r.busySince < 30 * 60_000) typing(thread);
    return;
  }
  t.running = false;
  r.busySince = 0;
  r.ready = false;
  saveState();
  await finish(thread, "⏹ claude завершился. Напиши что-нибудь — продолжу этот разговор.");
}

export async function watchSessions() {
  for (const [thread, t] of Object.entries(state.topics)) {
    if (!t.running) continue;
    await (t.attached ? watchAttached(thread, t) : watchOwn(thread, t));
  }
}

// Сессии, пережившие перезапуск бота: SessionStart уже был, ввод можно слать сразу.
export async function restoreReady() {
  for (const [thread, t] of Object.entries(state.topics)) {
    if (t.running && (await hasSession(sessionName(thread)))) rt(thread).ready = true;
  }
}
