// Периодика: события хуков, транскрипты и черновики раз в секунду; живость сессий — реже.
import fs from "node:fs";
import { state, rt, saveState, sessionName, isPrivate } from "./state.js";
import { say, typing } from "./telegram.js";
import { hasSession } from "./tmux.js";
import { stopSession } from "./sessions.js";
import { readEvents } from "./events.js";
import { readTranscript, flushOutput, startTurn, endTurn } from "./output.js";
import { findSession } from "./history.js";
import { readRegistry, pidAlive } from "./registry.js";

// У подключённой через /attach сессии нет хуков бота: начало и конец хода и смену разговора
// (/clear) берём из реестра claude.
function syncAttached(key, t) {
  const s = readRegistry(t.pid);
  if (!s) return;
  if (s.sessionId !== t.claudeSession) {
    const meta = findSession(s.sessionId);
    Object.assign(t, { claudeSession: s.sessionId, transcript: meta?.file ?? null, pos: meta ? fs.statSync(meta.file).size : 0 });
    saveState();
  }
  const r = rt(key);
  if (s.status === "busy" && !r.busy) startTurn(key);
  else if (s.status !== "busy" && r.busy) endTurn(key);
}

export function tick() {
  try { readEvents(); } catch (e) { console.error(`[events] ${e.message}`); }
  for (const [key, t] of Object.entries(state.topics)) {
    try {
      if (t.running && t.attached) syncAttached(key, t);
      readTranscript(key);
    } catch (e) { console.error(`[transcript ${key}] ${e.message}`); }
    flushOutput(key).catch((e) => console.error(`[output ${key}] ${e.message}`));
  }
}

async function finish(key, text) {
  readTranscript(key);
  endTurn(key);
  await flushOutput(key, { final: true });
  say(key, text);
}

async function watchAttached(key, t) {
  // Реестр мог читаться в момент перезаписи: отвязываем, только если процесса нет.
  if (pidAlive(t.pid)) {
    if (rt(key).busy && !isPrivate(key)) typing(key);
    return;
  }
  await stopSession(key);
  await finish(key, "⏹ Подключённый claude завершился. Напиши что-нибудь — продолжу этот разговор в новой сессии.");
}

async function watchOwn(key, t) {
  const r = rt(key);
  if (await hasSession(sessionName(key))) {
    if (r.busy && !isPrivate(key) && Date.now() - r.busySince < 30 * 60_000) typing(key);
    return;
  }
  t.running = false;
  r.ready = false;
  saveState();
  await finish(key, "⏹ claude завершился. Напиши что-нибудь — продолжу этот разговор.");
}

export async function watchSessions() {
  for (const [key, t] of Object.entries(state.topics)) {
    if (!t.running) continue;
    await (t.attached ? watchAttached(key, t) : watchOwn(key, t));
  }
}

// Сессии, пережившие перезапуск бота: SessionStart уже был, ввод можно слать сразу.
export async function restoreReady() {
  for (const [key, t] of Object.entries(state.topics)) {
    if (t.running && (await hasSession(sessionName(key)))) rt(key).ready = true;
  }
}
