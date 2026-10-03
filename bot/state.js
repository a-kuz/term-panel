import fs from "node:fs";
import { STATE_PATH, DEFAULT_CWD, DEFAULT_LAUNCH } from "./config.js";

export const state = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { offset: 0, topics: {} };

let saveTimer = null;
export function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(STATE_PATH + ".tmp", JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(STATE_PATH + ".tmp", STATE_PATH);
  }, 300);
}

export function topic(thread) {
  if (!state.topics[thread]) {
    state.topics[thread] = { cwd: DEFAULT_CWD, launch: DEFAULT_LAUNCH, verbose: true, running: false };
    saveState();
  }
  return state.topics[thread];
}

// Рабочие поля темы, которые не переживают перезапуск бота.
const live = new Map();
export function rt(thread) {
  if (!live.has(thread)) live.set(thread, { pending: [], inputBuf: [], inputTimer: null, outbox: [], busySince: 0, readyWaiter: null });
  return live.get(thread);
}

export const sessionName = (thread) => state.topics[thread]?.tmux || `cc-${thread}`;
export const paneTarget = (thread) => state.topics[thread]?.pane || `=${sessionName(thread)}:`;
