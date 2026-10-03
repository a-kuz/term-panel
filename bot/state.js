import fs from "node:fs";
import { STATE_PATH, CHAT_ID, DEFAULT_CWD, DEFAULT_LAUNCH } from "./config.js";

export const state = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { offset: 0, topics: {} };

// Тема адресуется ключом «<chat>_<thread>»; thread 0 — общий чат без темы (General).
export const makeKey = (chat, thread) => `${chat}_${thread || 0}`;
export function parseKey(key) {
  const i = key.lastIndexOf("_");
  return { chat: Number(key.slice(0, i)), thread: Number(key.slice(i + 1)) };
}
export const isGeneral = (key) => parseKey(key).thread === 0;
export const isPrivate = (key) => parseKey(key).chat > 0;

// Ключи вида «<thread>» — темы группы CHAT_ID.
for (const k of Object.keys(state.topics)) {
  if (/^\d+$/.test(k)) { state.topics[makeKey(CHAT_ID, k)] = state.topics[k]; delete state.topics[k]; }
}

let saveTimer = null;
export function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(STATE_PATH + ".tmp", JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(STATE_PATH + ".tmp", STATE_PATH);
  }, 300);
}

export function topic(key) {
  if (!state.topics[key]) {
    state.topics[key] = { cwd: DEFAULT_CWD, launch: DEFAULT_LAUNCH, verbose: true, running: false };
    saveState();
  }
  return state.topics[key];
}

// Рабочие поля темы, которые не переживают перезапуск бота.
const live = new Map();
export function rt(key) {
  if (!live.has(key)) live.set(key, { pending: [], inputBuf: [], inputTimer: null, turn: null, busy: false, busySince: 0, readyWaiter: null });
  return live.get(key);
}

// Сессии тем группы — cc-<thread> (их видит веб-панель term), личных чатов — cc-u<chat>_<thread>.
export function sessionName(key) {
  const t = state.topics[key];
  if (t?.tmux) return t.tmux;
  const { chat, thread } = parseKey(key);
  return chat === CHAT_ID ? `cc-${thread}` : `cc-u${chat}_${thread}`;
}
export const paneTarget = (key) => state.topics[key]?.pane || `=${sessionName(key)}:`;
