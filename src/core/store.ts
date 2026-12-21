// Состояние разговоров в run/bot-state.json. Разговор адресуется строковым id; его формат задаёт
// канал, который разговор создал, ядру он безразличен.
import fs from "node:fs";
import path from "node:path";
import { RUN_DIR } from "../config.ts";
import type { Terminal } from "../rex.ts";

export interface Attachment {
  block: string;
  // Процесс claude.
  pid: number;
  // Название сессии rex.
  label: string;
}

export interface Conversation {
  cwd: string;
  launch: string;
  activeLaunch?: string;
  customLaunch?: boolean;
  // Сессия rex, где открывается вкладка разговора; задаёт канал.
  space?: string;
  // Имя сессии координатора; роль описана в cc-plugin/coordinator.md.
  coordinator?: string;
  // Имя новой сессии claude (--name): по нему её находят другие сессии в ListAgents.
  name?: string;
  verbose: boolean;
  running: boolean;
  // Терминал, который создаёт бот; есть, только пока claude запущен.
  terminal?: Terminal;
  // Чужой claude, подключённый через /attach: бот его не запускал и не останавливает.
  attached?: Attachment;
  claudeSession?: string | null;
  transcript?: string | null;
  // Название разговора из транскрипта claude.
  title?: string;
  titleTranscript?: string;
  customTitle?: string;
  // Сколько байт транскрипта уже прочитано.
  pos?: number;
}

interface StateFile {
  conversations: Record<string, Conversation>;
  // Данные каналов, например offset getUpdates Telegram.
  channels: Record<string, object>;
}

const STATE_PATH = path.join(RUN_DIR, "bot-state.json");

function load(): StateFile {
  fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(STATE_PATH)) return { conversations: {}, channels: {} };
  return JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) as StateFile;
}

const state = load();

export const conversations = state.conversations;

export const conversation = (id: string): Conversation | undefined => conversations[id];

export function createConversation(id: string, init: Conversation): Conversation {
  conversations[id] ??= init;
  save();
  return conversations[id];
}

export function deleteConversation(id: string): void {
  delete conversations[id];
  save();
}

export function channelState<T extends object>(name: string, init: T): T {
  return (state.channels[name] ??= init) as T;
}

let saveTimer: NodeJS.Timeout | undefined;

export function save(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(STATE_PATH + ".tmp", JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(STATE_PATH + ".tmp", STATE_PATH);
  }, 300);
}
