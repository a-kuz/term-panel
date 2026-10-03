// События хуков cc-plugin: строки «<тема>\t<JSON>» в run/hooks.log.
import fs from "node:fs";
import { EVENTS_PATH, CHAT_ID, esc, shortHome, terminalButton } from "./config.js";
import { state, topic, rt, saveState, sessionName, makeKey, isPrivate } from "./state.js";
import { say, typing } from "./telegram.js";
import { deliverInput } from "./sessions.js";
import { readTranscript, flushOutput, startTurn, endTurn } from "./output.js";
import { sendScreen } from "./screen.js";

let eventsPos = 0;
let eventsPartial = "";

// Пропустить события, накопившиеся, пока бот не работал.
export function skipOldEvents() {
  if (fs.existsSync(EVENTS_PATH)) eventsPos = fs.statSync(EVENTS_PATH).size;
}

export function readEvents() {
  if (!fs.existsSync(EVENTS_PATH)) return;
  const size = fs.statSync(EVENTS_PATH).size;
  if (size < eventsPos) eventsPos = 0;
  if (size === eventsPos) return;
  const fd = fs.openSync(EVENTS_PATH, "r");
  const buf = Buffer.alloc(size - eventsPos);
  fs.readSync(fd, buf, 0, buf.length, eventsPos);
  fs.closeSync(fd);
  eventsPos = size;
  const lines = (eventsPartial + buf.toString("utf8")).split("\n");
  eventsPartial = lines.pop();
  for (const line of lines) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    // Сессии, запущенные до перехода на ключи «<chat>_<thread>», присылают номер темы группы.
    const raw = line.slice(0, tab);
    try { onEvent(/^\d+$/.test(raw) ? makeKey(CHAT_ID, raw) : raw, JSON.parse(line.slice(tab + 1))); }
    catch (e) { console.error(`[event] ${e.message}`); }
  }
}

function onEvent(key, ev) {
  if (!state.topics[key]) return;
  const t = topic(key);
  const r = rt(key);
  if (ev.transcript_path && ev.transcript_path !== t.transcript) {
    t.transcript = ev.transcript_path;
    t.pos = fs.existsSync(t.transcript) ? fs.statSync(t.transcript).size : 0;
  }
  if (ev.session_id) t.claudeSession = ev.session_id;
  saveState();
  switch (ev.hook_event_name) {
    case "SessionStart": {
      clearTimeout(r.readyWaiter);
      if (!r.ready) {
        say(key, `✅ claude готов · <code>${esc(shortHome(ev.cwd || t.cwd))}</code> · <code>${esc(ev.session_id || "")}</code>`,
          terminalButton(sessionName(key)));
      }
      r.ready = true;
      const pending = r.pending.splice(0);
      if (pending.length) setTimeout(() => deliverInput(key, pending.join("\n")), 800);
      break;
    }
    case "UserPromptSubmit":
      startTurn(key);
      if (!isPrivate(key)) typing(key);
      break;
    case "Stop":
      readTranscript(key);
      endTurn(key);
      flushOutput(key, { final: true });
      break;
    case "Notification":
      if (ev.notification_type === "idle_prompt") break;
      readTranscript(key);
      setTimeout(() => flushOutput(key, { final: true }).then(() => sendScreen(key, ev.message || "Claude ждёт ответа")), 400);
      break;
  }
}
