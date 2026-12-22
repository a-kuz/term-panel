// claude в терминалах rex: запуск, остановка, подключение чужого, ввод и экран.
import crypto from "node:crypto";
import path from "node:path";
import { codexInput } from "./codex.ts";
import { ROOT, PLUGIN_DIR, SHELL, TERM_COLUMNS, TERM_ROWS } from "../config.ts";
import { capture, closeTerminal, createTerminal, isRunning, paste, sendKeys, sessionLabel } from "../rex.ts";
import { errorMessage, fileSize, isDir, shq } from "../util.ts";
import { conversation, save, type Conversation } from "./store.ts";
import { live, endTurn } from "./live.ts";
import { resetWatch } from "./watchdog.ts";
import { emit } from "./events.ts";
import { HOOKS_LOG } from "./hooks.ts";
import { ANSWERS_DIR } from "./questions.ts";
import { menuOpen, statusLine } from "./screen.ts";
import { pidAlive, type RunningClaude } from "./registry.ts";

// Без REX_* хук rex молчит: он просит claude переименовать сессию и поднимает его сам после перезапуска сервера.
const UNSET_VARS = "CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_SESSION_ID CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_EXECPATH CLAUDE_PID CLAUDE_EFFORT AI_AGENT TMUX TMUX_PANE REX_BLOCK REX_SESSION REX_SERVER";

export type StartMode = { resume?: string; continue?: boolean };

function get(id: string): Conversation {
  const c = conversation(id);
  if (!c) throw new Error(`разговора ${id} нет`);
  return c;
}

// Название вкладки в rex.
export const sessionName = (c: Conversation) => c.attached?.label ?? (c.title || c.coordinator || path.basename(c.cwd));

function blockOf(c: Conversation): string {
  const block = c.attached?.block ?? c.terminal?.block;
  if (!block) throw new Error("терминал не запущен");
  return block;
}

export async function isAlive(id: string): Promise<boolean> {
  const c = conversation(id);
  if (c?.attached) return pidAlive(c.attached.pid);
  return !!c?.terminal && isRunning(c.terminal);
}

// Свой claude убивается вместе со своей вкладкой rex, подключённый только отвязывается.
export async function stop(id: string): Promise<void> {
  const c = get(id);
  c.running = false;
  resetWatch(id);
  clearTimeout(live(id).readyTimer);
  endTurn(id);
  if (c.attached) delete c.attached;
  else if (c.terminal) {
    await closeTerminal(c.terminal);
    delete c.terminal;
  }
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
  const name = c.coordinator ?? (mode.resume || mode.continue ? undefined : c.name);
  const cmd = codex
    ? `exec ${shq(process.execPath)} ${shq(ROOT + "/src/core/codex.ts")} ${shq(c.claudeSession!)}`
    : `${c.launch} --plugin-dir ${shq(PLUGIN_DIR)} ${name ? `--name ${shq(name)} ` : ""}${flag}`;
  const inner = `unset ${UNSET_VARS}; export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1 CLAUDE_CODE_DISABLE_AUTO_MEMORY=1; cd ${shq(c.cwd)} && ${cmd}`;
  c.terminal = await createTerminal({
    space: c.space ?? "claude", label: sessionName(c), cwd: c.cwd, columns: TERM_COLUMNS, rows: TERM_ROWS,
    env: { CCBOT_CONV: id, CCBOT_HOOKS: HOOKS_LOG, CCBOT_ANSWERS: ANSWERS_DIR, CCBOT_COORDINATOR: c.coordinator ?? "" },
    command: [SHELL, "-ilc", inner],
  });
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
  const label = await sessionLabel(claude.block);
  if (c.running) await stop(id);
  Object.assign(c, {
    activeLaunch: "claude",
    attached: { block: claude.block, pid: claude.pid, label },
    cwd: claude.cwd,
    running: true,
    claudeSession: claude.sessionId,
    transcript: claude.transcript,
    pos: claude.transcript ? (fileSize(claude.transcript) ?? 0) : 0,
  });
  save();
  live(id).ready = true;
}

// true — claude принял текст. Ошибка уходит событием error.
export async function deliver(id: string, text: string): Promise<boolean> {
  const l = live(id);
  if (!l.ready) return new Promise((done) => l.pending.push({ text, done }));
  try {
    const c = get(id);
    await (c.activeLaunch === "codex" && !c.attached ? codexInput(c.claudeSession!, text) : paste(blockOf(c), text));
    return true;
  } catch (e) {
    emit({ type: "error", id, message: errorMessage(e) });
    return false;
  }
}

// Можно вставить текст, который пользователь не набирал: claude работает и не ждёт выбора на экране,
// где Enter после вставки подтвердил бы пункт меню.
export async function acceptsInput(id: string): Promise<boolean> {
  const c = conversation(id);
  const l = live(id);
  if (!c?.running || !l.ready || l.question) return false;
  const text = await screen(id, 25);
  return text !== null && !menuOpen(text);
}

// Подряд пришедшие куски склеиваются в один ввод: длинный текст мессенджеры режут на несколько сообщений.
// Если claude не работает, он запускается с прошлым разговором.
export function send(id: string, text: string): Promise<boolean> {
  const l = live(id);
  const result = new Promise<boolean>((done) => l.inputBuf.push({ text, done }));
  clearTimeout(l.inputTimer);
  l.inputTimer = setTimeout(async () => {
    const inputs = l.inputBuf;
    l.inputBuf = [];
    let ok = false;
    try {
      const c = get(id);
      if (!c.running || !(await isAlive(id))) {
        await restart(id);
        emit({ type: "autostart", id, cwd: c.cwd });
      }
      ok = await deliver(id, inputs.map((i) => i.text).join("\n"));
    } catch (e) {
      emit({ type: "error", id, message: errorMessage(e) });
    }
    for (const i of inputs) i.done(ok);
  }, 700);
  return result;
}

export function pressKeys(id: string, keys: string[]): Promise<unknown> {
  const c = get(id);
  if (!c.attached && c.activeLaunch === "codex" && ["Escape", "C-c"].includes(keys[0])) {
    return codexInput(c.claudeSession!, null);
  }
  return sendKeys(blockOf(c), keys);
}

// Экран терминала или null, если сессии нет.
export async function screen(id: string, lines?: number): Promise<string | null> {
  const c = get(id);
  if (!(await isAlive(id))) return null;
  return capture(blockOf(c), lines);
}

export async function currentStatus(id: string): Promise<string | null> {
  try {
    const s = await screen(id, 20);
    return s ? statusLine(s) : null;
  } catch {
    return null;
  }
}
