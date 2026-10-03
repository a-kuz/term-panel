// Запуск и остановка claude в tmux, доставка ввода.
import fs from "node:fs";
import crypto from "node:crypto";
import { EVENTS_PATH, PLUGIN_DIR, SHELL, TMUX_WIDTH, TMUX_HEIGHT, esc, shq, shortHome } from "./config.js";
import { topic, rt, saveState, sessionName } from "./state.js";
import { say } from "./telegram.js";
import { tmux, hasSession, typeText } from "./tmux.js";
import { sendScreen } from "./screen.js";

const UNSET_VARS = "CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_SESSION_ID CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_EXECPATH CLAUDE_PID CLAUDE_EFFORT AI_AGENT TMUX TMUX_PANE";

export async function stopSession(thread) {
  const t = topic(thread);
  t.running = false;
  saveState();
  rt(thread).busySince = 0;
  // Подключённую через /attach сессию бот не создавал и не убивает, только отвязывает.
  if (t.attached) {
    for (const k of ["attached", "tmux", "pane", "pid"]) delete t[k];
    saveState();
    return;
  }
  if (await hasSession(sessionName(thread))) await tmux(["kill-session", "-t", `=${sessionName(thread)}`]);
}

// mode: { resume: id } | { continue: true } | {} (новый разговор).
// claude идёт через login-shell, чтобы работали функции и PATH из .zshrc.
export async function startSession(thread, mode = {}) {
  const t = topic(thread);
  if (!fs.existsSync(t.cwd) || !fs.statSync(t.cwd).isDirectory()) throw new Error(`папки ${t.cwd} нет`);
  await stopSession(thread);
  let flag;
  if (mode.resume) flag = `--resume ${shq(mode.resume)}`;
  else if (mode.continue) flag = "--continue";
  else { t.claudeSession = crypto.randomUUID(); flag = `--session-id ${t.claudeSession}`; }
  const inner = `unset ${UNSET_VARS}; export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1; cd ${shq(t.cwd)} && ${t.launch} --plugin-dir ${shq(PLUGIN_DIR)} ${flag}`;
  await tmux(["new-session", "-d", "-s", sessionName(thread), "-x", TMUX_WIDTH, "-y", TMUX_HEIGHT, "-c", t.cwd,
    "-e", `TGCC_TOPIC=${thread}`, "-e", `TGCC_EVENTS=${EVENTS_PATH}`, SHELL, "-ilc", inner]);
  t.running = true;
  t.transcript = null;
  saveState();
  const r = rt(thread);
  r.ready = false;
  clearTimeout(r.readyWaiter);
  // Нет SessionStart — значит claude ждёт ответа на экране (доверие к папке, выбор и т.п.).
  r.readyWaiter = setTimeout(() => { if (!r.ready && topic(thread).running) sendScreen(thread, "Claude ещё не запустился, на экране:"); }, 8000);
}

export function deliverInput(thread, text) {
  const r = rt(thread);
  if (!r.ready) { r.pending.push(text); return; }
  typeText(thread, text).catch((e) => say(thread, `⚠️ ${esc(e.message)}`));
}

// Длинный текст Telegram режет на несколько сообщений: склеиваем то, что пришло подряд.
export function queueInput(thread, text) {
  const r = rt(thread);
  r.inputBuf.push(text);
  clearTimeout(r.inputTimer);
  r.inputTimer = setTimeout(async () => {
    const joined = r.inputBuf.join("\n");
    r.inputBuf = [];
    const t = topic(thread);
    if (!t.running || !(await hasSession(sessionName(thread)))) {
      try {
        await startSession(thread, t.claudeSession && t.transcript ? { resume: t.claudeSession } : {});
        await say(thread, `▶️ Запускаю claude в <code>${esc(shortHome(t.cwd))}</code>`);
      } catch (e) {
        return say(thread, `⚠️ ${esc(e.message)}`);
      }
    }
    deliverInput(thread, joined);
  }, 700);
}
