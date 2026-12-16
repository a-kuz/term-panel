// claude в tmux: запуск, остановка, подключение чужого, ввод и экран.
import crypto from "node:crypto";
import { codexInput } from "./codex.ts";
import { ROOT, PLUGIN_DIR, SHELL, TMUX_HEIGHT, TMUX_WIDTH } from "../config.ts";
import { capture, hasSession, killSession, paste, sendKeys, sessionTarget, tmux } from "../tmux.ts";
import { errorMessage, fileSize, isDir, shq } from "../util.ts";
import { conversation, save, type Conversation } from "./store.ts";
import { live, endTurn } from "./live.ts";
import { resetWatch } from "./watchdog.ts";
import { emit } from "./events.ts";
import { HOOKS_LOG } from "./hooks.ts";
import { ANSWERS_DIR } from "./questions.ts";
import { statusLine } from "./screen.ts";
import type { RunningClaude } from "./registry.ts";

const UNSET_VARS = "CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_SESSION_ID CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_EXECPATH CLAUDE_PID CLAUDE_EFFORT AI_AGENT TMUX TMUX_PANE";

export type StartMode = { resume?: string; continue?: boolean };

function get(id: string): Conversation {
  const c = conversation(id);
  if (!c) throw new Error(`разговора ${id} нет`);
  return c;
}

export const sessionName = (c: Conversation) => c.attached?.tmux ?? c.tmux;

const paneTarget = (c: Conversation) => c.attached?.pane || sessionTarget(sessionName(c));

export async function isAlive(id: string): Promise<boolean> {
  const c = conversation(id);
  return !!c && (await hasSession(sessionName(c)));
}

// Свой claude убивается вместе с tmux-сессией, подключённый только отвязывается.
export async function stop(id: string): Promise<void> {
  const c = get(id);
  c.running = false;
  resetWatch(id);
  clearTimeout(live(id).readyTimer);
  endTurn(id);
  if (c.attached) delete c.attached;
  else if (await hasSession(c.tmux)) await killSession(c.tmux);
  save();
}

// claude идёт через login-shell, чтобы работали функции и PATH из .zshrc. Хуки cc-plugin пишут
// события в HOOKS_LOG с id разговора из CCBOT_CONV и ждут ответов на вопросы в ANSWERS_DIR.
export async function start(id: string, mode: StartMode = {}): Promise<void> {
  const c = get(id);
  if (!isDir(c.cwd)) throw new Error(`папки ${c.cwd} нет`);
  await stop(id);
  const codex = c.launch === "codex";
  let flag;
  if (mode.resume) flag = `--resume ${shq(mode.resume)}`;
  else if (mode.continue) flag = "--continue";
  else {
    c.claudeSession = crypto.randomUUID();
    flag = `--session-id ${c.claudeSession}`;
  }
  if (codex && mode.resume) c.claudeSession = mode.resume;
  const cmd = codex
    ? `exec ${shq(process.execPath)} ${shq(ROOT + "/src/core/codex.ts")} ${shq(c.claudeSession!)}`
    : `${c.launch} --plugin-dir ${shq(PLUGIN_DIR)} ${c.coordinator ? `--name ${shq(c.coordinator)} ` : ""}${flag}`;
  const inner = `unset ${UNSET_VARS}; export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1 CLAUDE_CODE_DISABLE_AUTO_MEMORY=1; cd ${shq(c.cwd)} && ${cmd}`;
  await tmux(["new-session", "-d", "-s", c.tmux, "-x", TMUX_WIDTH, "-y", TMUX_HEIGHT, "-c", c.cwd,
    "-e", `CCBOT_CONV=${id}`, "-e", `CCBOT_HOOKS=${HOOKS_LOG}`, "-e", `CCBOT_ANSWERS=${ANSWERS_DIR}`,
    "-e", `CCBOT_COORDINATOR=${c.coordinator ?? ""}`, SHELL, "-ilc", inner]);
  c.running = true;
  c.activeLaunch = c.launch;
  c.transcript = null;
  save();
  const l = live(id);
  l.ready = false;
  clearTimeout(l.readyTimer);
  l.readyTimer = setTimeout(() => {
    if (!l.ready && c.running) emit({ type: "not-started", id });
  }, 8000);
}

// Перезапуск с тем же разговором, если он уже записан на диск.
export function restart(id: string): Promise<void> {
  const c = get(id);
  const codex = c.launch === "codex";
  const resumable = codex ? c.activeLaunch === "codex" : c.activeLaunch !== "codex" && !!c.transcript;
  return start(id, c.claudeSession && resumable ? { resume: c.claudeSession } : {});
}

export async function attach(id: string, claude: RunningClaude): Promise<void> {
  const c = get(id);
  if (c.running) await stop(id);
  Object.assign(c, {
    activeLaunch: "claude",
    attached: { tmux: claude.tmuxSession, pane: claude.pane, pid: claude.pid },
    cwd: claude.cwd,
    running: true,
    claudeSession: claude.sessionId,
    transcript: claude.transcript,
    pos: claude.transcript ? (fileSize(claude.transcript) ?? 0) : 0,
  });
  save();
  live(id).ready = true;
}

export function deliver(id: string, text: string): void {
  const l = live(id);
  if (!l.ready) {
    l.pending.push(text);
    return;
  }
  const c = get(id);
  const delivery = c.activeLaunch === "codex" && !c.attached
    ? codexInput(c.claudeSession!, text) : paste(paneTarget(c), text);
  delivery.catch((e) => emit({ type: "error", id, message: errorMessage(e) }));
}

// Подряд пришедшие куски склеиваются в один ввод: длинный текст мессенджеры режут на несколько сообщений.
// Если claude не работает, он запускается с прошлым разговором.
export function send(id: string, text: string): void {
  const l = live(id);
  l.inputBuf.push(text);
  clearTimeout(l.inputTimer);
  l.inputTimer = setTimeout(async () => {
    const joined = l.inputBuf.join("\n");
    l.inputBuf = [];
    const c = get(id);
    if (!c.running || !(await hasSession(sessionName(c)))) {
      try {
        await restart(id);
        emit({ type: "autostart", id, cwd: c.cwd });
      } catch (e) {
        emit({ type: "error", id, message: errorMessage(e) });
        return;
      }
    }
    deliver(id, joined);
  }, 700);
}

export function pressKeys(id: string, keys: string[]): Promise<unknown> {
  const c = get(id);
  if (!c.attached && c.activeLaunch === "codex" && ["Escape", "C-c"].includes(keys[0])) {
    return codexInput(c.claudeSession!, null);
  }
  return sendKeys(paneTarget(c), keys);
}

// Экран терминала или null, если сессии нет.
export async function screen(id: string, lines?: number): Promise<string | null> {
  const c = get(id);
  if (!(await hasSession(sessionName(c)))) return null;
  return capture(paneTarget(c), lines);
}

export async function currentStatus(id: string): Promise<string | null> {
  try {
    const s = await screen(id, 20);
    return s ? statusLine(s) : null;
  } catch {
    return null;
  }
}
