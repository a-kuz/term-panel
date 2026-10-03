// Запуск и остановка claude в tmux, доставка ввода.
import fs from "node:fs";
import crypto from "node:crypto";
import { EVENTS_PATH, PLUGIN_DIR, SHELL, TMUX_WIDTH, TMUX_HEIGHT, esc, shq, shortHome } from "./config.js";
import { topic, rt, saveState, sessionName } from "./state.js";
import { say } from "./telegram.js";
import { tmux, hasSession, typeText } from "./tmux.js";
import { sendScreen } from "./screen.js";
import { endTurn } from "./output.js";

const UNSET_VARS = "CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_SESSION_ID CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_EXECPATH CLAUDE_PID CLAUDE_EFFORT AI_AGENT TMUX TMUX_PANE";

export async function stopSession(key) {
  const t = topic(key);
  t.running = false;
  saveState();
  endTurn(key);
  // Подключённую через /attach сессию бот не создавал и не убивает, только отвязывает.
  if (t.attached) {
    for (const k of ["attached", "tmux", "pane", "pid"]) delete t[k];
    saveState();
    return;
  }
  if (await hasSession(sessionName(key))) await tmux(["kill-session", "-t", `=${sessionName(key)}`]);
}

// mode: { resume: id } | { continue: true } | {} (новый разговор).
// claude идёт через login-shell, чтобы работали функции и PATH из .zshrc.
export async function startSession(key, mode = {}) {
  const t = topic(key);
  if (!fs.existsSync(t.cwd) || !fs.statSync(t.cwd).isDirectory()) throw new Error(`папки ${t.cwd} нет`);
  await stopSession(key);
  let flag;
  if (mode.resume) flag = `--resume ${shq(mode.resume)}`;
  else if (mode.continue) flag = "--continue";
  else { t.claudeSession = crypto.randomUUID(); flag = `--session-id ${t.claudeSession}`; }
  const inner = `unset ${UNSET_VARS}; export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1; cd ${shq(t.cwd)} && ${t.launch} --plugin-dir ${shq(PLUGIN_DIR)} ${flag}`;
  await tmux(["new-session", "-d", "-s", sessionName(key), "-x", TMUX_WIDTH, "-y", TMUX_HEIGHT, "-c", t.cwd,
    "-e", `TGCC_TOPIC=${key}`, "-e", `TGCC_EVENTS=${EVENTS_PATH}`, SHELL, "-ilc", inner]);
  t.running = true;
  t.transcript = null;
  saveState();
  const r = rt(key);
  r.ready = false;
  clearTimeout(r.readyWaiter);
  // Нет SessionStart — значит claude ждёт ответа на экране (доверие к папке, выбор и т.п.).
  r.readyWaiter = setTimeout(() => { if (!r.ready && topic(key).running) sendScreen(key, "Claude ещё не запустился, на экране:"); }, 8000);
}

export function deliverInput(key, text) {
  const r = rt(key);
  if (!r.ready) { r.pending.push(text); return; }
  typeText(key, text).catch((e) => say(key, `⚠️ ${esc(e.message)}`));
}

// Длинный текст Telegram режет на несколько сообщений: склеиваем то, что пришло подряд.
export function queueInput(key, text) {
  const r = rt(key);
  r.inputBuf.push(text);
  clearTimeout(r.inputTimer);
  r.inputTimer = setTimeout(async () => {
    const joined = r.inputBuf.join("\n");
    r.inputBuf = [];
    const t = topic(key);
    if (!t.running || !(await hasSession(sessionName(key)))) {
      try {
        await startSession(key, t.claudeSession && t.transcript ? { resume: t.claudeSession } : {});
        await say(key, `▶️ Запускаю claude в <code>${esc(shortHome(t.cwd))}</code>`);
      } catch (e) {
        return say(key, `⚠️ ${esc(e.message)}`);
      }
    }
    deliverInput(key, joined);
  }, 700);
}
