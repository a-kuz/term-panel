// Периодика ядра: события хуков и транскрипты раз в секунду, живость сессий реже.
import { renameTerminal, wasReplaced } from "../rex.ts";
import { errorMessage, fileSize } from "../util.ts";
import { conversations, save, type Conversation } from "./store.ts";
import { live, beginTurn, endTurn } from "./live.ts";
import { emit, subscribe } from "./events.ts";
import { readHooks, skipOldHooks, type HookEvent } from "./hooks.ts";
import { readTranscript } from "./transcript.ts";
import { findSession } from "./history.ts";
import { busySessions, registryEntry } from "./registry.ts";
import { deliver, isAlive, restart, stop } from "./sessions.ts";
import { askQuestion, clearAnswers } from "./questions.ts";

function onHook(id: string, ev: HookEvent): void {
  const c = conversations[id];
  if (!c) return;
  if (ev.codex && (!c.running || c.activeLaunch !== "codex" || ev.session_id !== c.claudeSession)) return;
  if (!ev.codex && c.activeLaunch === "codex" && !c.attached) return;
  const l = live(id);
  if (ev.transcript_path && ev.transcript_path !== c.transcript) {
    c.transcript = ev.transcript_path;
    c.pos = fileSize(c.transcript) ?? 0;
  }
  if (ev.session_id) c.claudeSession = ev.session_id;
  save();
  switch (ev.hook_event_name) {
    case "SessionStart": {
      clearTimeout(l.readyTimer);
      if (!l.ready) emit({ type: "ready", id, cwd: ev.cwd || c.cwd, sessionId: ev.session_id ?? "" });
      l.ready = true;
      const pending = l.pending.splice(0);
      if (pending.length) setTimeout(async () => {
        const ok = await deliver(id, pending.map((p) => p.text).join("\n"));
        for (const p of pending) p.done(ok);
      }, 800);
      break;
    }
    case "CodexMessage":
      if (ev.message) emit({ type: "block", id, block: { kind: "text", markdown: ev.message } });
      break;
    case "CodexTitle":
      if (ev.message) {
        c.title = ev.message;
        emit({ type: "title", id, title: ev.message });
      }
      break;
    case "UserPromptSubmit":
      beginTurn(id);
      break;
    case "Stop":
      readTranscript(id);
      endTurn(id);
      break;
    case "PreToolUse":
      if (ev.tool_name !== "AskUserQuestion" || !ev.tool_use_id) break;
      readTranscript(id);
      askQuestion(id, ev.tool_use_id, ev.tool_input ?? {});
      break;
    case "SendFile":
      if (!ev.request_id || !ev.files?.length) break;
      readTranscript(id);
      emit({ type: "files", id, requestId: ev.request_id, files: ev.files });
      break;
    case "NewTopic":
      if (!ev.request_id || !ev.title) break;
      emit({ type: "new-topic", id, requestId: ev.request_id, title: ev.title, task: ev.task ?? "" });
      break;
    case "Notification":
      if (ev.notification_type === "idle_prompt") break;
      readTranscript(id);
      emit({ type: "attention", id, message: ev.message ?? null });
      break;
  }
}

// У подключённого через /attach claude нет хуков бота: начало и конец хода и смену разговора
// (/clear) показывает реестр claude.
function syncAttached(id: string, c: Conversation): void {
  const s = c.attached && registryEntry(c.attached.pid);
  if (!s) return;
  if (s.sessionId !== c.claudeSession) {
    const meta = findSession(s.sessionId);
    Object.assign(c, { claudeSession: s.sessionId, transcript: meta?.file ?? null, pos: meta ? (fileSize(meta.file) ?? 0) : 0 });
    save();
  }
  const busy = live(id).busy;
  if (s.status === "busy" && !busy) beginTurn(id);
  else if (s.status !== "busy" && busy) endTurn(id);
}

function tick(): void {
  try {
    for (const { id, event } of readHooks()) onHook(id, event);
  } catch (e) {
    console.error(`[hooks] ${errorMessage(e)}`);
  }
  for (const [id, c] of Object.entries(conversations)) {
    try {
      if (c.running && c.attached) syncAttached(id, c);
      readTranscript(id);
    } catch (e) {
      console.error(`[transcript ${id}] ${errorMessage(e)}`);
    }
  }
}

async function watch(): Promise<void> {
  for (const [id, c] of Object.entries(conversations)) {
    if (!c.running || (await isAlive(id))) continue;
    if (c.terminal && (await wasReplaced(c.terminal))) {
      console.error(`[watch ${id}] сервер rex перезапускался, продолжаю разговор`);
      await restart(id);
      emit({ type: "restarted", id });
      continue;
    }
    const attached = !!c.attached;
    readTranscript(id);
    await stop(id);
    live(id).ready = false;
    emit({ type: "exited", id, attached });
  }
}

export function startCore(): void {
  skipOldHooks();
  clearAnswers();
  // Вкладка в rex называется так же, как разговор.
  subscribe((e) => {
    const terminal = e.type === "title" && conversations[e.id]?.terminal;
    if (terminal) renameTerminal(terminal, e.title).catch((err) => console.error(`[rex ${e.id}] ${errorMessage(err)}`));
  });
  setInterval(tick, 1000);
  setInterval(() => watch().catch((e) => console.error(`[watch] ${errorMessage(e)}`)), 4500);
}

// Сессии, пережившие перезапуск бота: SessionStart уже был, ввод можно слать сразу. Ход, начатый
// до перезапуска, продолжается: UserPromptSubmit уже был, конец хода придёт хуком Stop.
export async function restoreReady(): Promise<void> {
  const busy = busySessions();
  for (const [id, c] of Object.entries(conversations)) {
    if (!c.running || !(await isAlive(id))) continue;
    live(id).ready = true;
    if (!c.attached && c.claudeSession && busy.has(c.claudeSession)) beginTurn(id);
  }
}
