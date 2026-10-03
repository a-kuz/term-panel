// События хуков cc-plugin: строки «<тема>\t<JSON>» в run/hooks.log.
import fs from "node:fs";
import { EVENTS_PATH, esc, shortHome, terminalButton } from "./config.js";
import { state, topic, rt, saveState, sessionName } from "./state.js";
import { say, typing } from "./telegram.js";
import { deliverInput } from "./sessions.js";
import { readTranscript, flushOutbox } from "./transcript.js";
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
    try { onEvent(line.slice(0, tab), JSON.parse(line.slice(tab + 1))); }
    catch (e) { console.error(`[event] ${e.message}`); }
  }
}

function onEvent(thread, ev) {
  if (!state.topics[thread]) return;
  const t = topic(thread);
  const r = rt(thread);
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
        say(thread, `✅ claude готов · <code>${esc(shortHome(ev.cwd || t.cwd))}</code> · <code>${esc(ev.session_id || "")}</code>`,
          terminalButton(sessionName(thread)));
      }
      r.ready = true;
      const pending = r.pending.splice(0);
      if (pending.length) setTimeout(() => deliverInput(thread, pending.join("\n")), 800);
      break;
    }
    case "UserPromptSubmit":
      r.busySince = Date.now();
      typing(thread);
      break;
    case "Stop":
      r.busySince = 0;
      readTranscript(thread);
      break;
    case "Notification":
      if (ev.notification_type === "idle_prompt") break;
      readTranscript(thread);
      setTimeout(() => flushOutbox(thread).then(() => sendScreen(thread, ev.message || "Claude ждёт ответа")), 400);
      break;
  }
}
