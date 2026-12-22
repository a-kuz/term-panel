// Настройки Telegram читает бот, записывает страница управления группами. Сессии тем хранятся отдельно в bot-state.json.
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CWD, DEFAULT_LAUNCH, RUN_DIR, telegram } from "./config.ts";
import { expandHome } from "./util.ts";

export const profiles = [
  { id: "default", name: "Claude", launch: DEFAULT_LAUNCH, provider: "Anthropic" },
  { id: "opus", name: "Claude Opus", launch: "claude --model opus", provider: "Anthropic" },
  { id: "au", name: "Warlock", launch: "au", provider: "AUDN" },
  { id: "ki", name: "Kimi · ki", launch: "ki", provider: "Moonshot" },
  { id: "ki2", name: "Kimi · ki2", launch: "ki2", provider: "Moonshot" },
  { id: "codex", name: "Codex", launch: "codex", provider: "OpenAI" },
  { id: "hui", name: "Huihui Qwen", launch: "hui", provider: "Huihui" },
  { id: "neon-gemini", name: "Gemini Neon", launch: "neon-gemini", provider: "Google" },
];

export const getProfile = (id: string) => profiles.find(p => p.id === id);
export const launchName = (launch: string) => profiles.find(p => p.launch === launch)?.name ?? "AI";

export interface Group {
  chatId: number;
  title: string;
  profile: string;
  enabled: boolean;
  forum?: boolean;
  // Папка новых тем и координатора.
  cwd?: string;
  // General ведёт одну постоянную сессию, которая раздаёт задачи темам.
  coordinator?: boolean;
  // Кому, кроме ALLOWED_USERS, бот отвечает в этой группе.
  users?: number[];
}

export const groupFile = path.join(RUN_DIR, "telegram-groups.json");

export function validChatId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value < 0;
}

export function readGroups(file = groupFile): Group[] {
  if (!fs.existsSync(file)) {
    return validChatId(telegram.chatId)
      ? [{ chatId: telegram.chatId, title: "Telegram", profile: "default", enabled: true }]
      : [];
  }
  const groups: Group[] = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(groups) || groups.some(g => !validChatId(g?.chatId)
    || typeof g.title !== "string" || !getProfile(g.profile) || typeof g.enabled !== "boolean"
    || (g.forum !== undefined && typeof g.forum !== "boolean")
    || (g.cwd !== undefined && typeof g.cwd !== "string")
    || (g.coordinator !== undefined && typeof g.coordinator !== "boolean")
    || (g.users !== undefined && !(Array.isArray(g.users) && g.users.every((u) => Number.isSafeInteger(u) && u > 0))))
    || new Set(groups.map(g => g.chatId)).size !== groups.length) {
    throw new Error("Проверьте настройки групп Telegram");
  }
  return groups;
}

export function groupFor(chatId: number): Group | undefined {
  return chatId < 0 ? readGroups().find(g => g.chatId === chatId) : undefined;
}

export function launchForChat(chatId: number): string {
  if (chatId > 0) return DEFAULT_LAUNCH;
  const group = groupFor(chatId);
  const profile = group?.enabled && getProfile(group.profile);
  if (!profile) throw new Error("Группа отключена");
  return profile.launch;
}

export const boundDir = (chatId: number): string | undefined => {
  const cwd = groupFor(chatId)?.cwd;
  return cwd && expandHome(cwd);
};

export const cwdForChat = (chatId: number): string => boundDir(chatId) ?? DEFAULT_CWD;

export const groupAllows = (group: Group | undefined, userId: number): boolean =>
  group?.enabled === true && (telegram.allowed.has(userId) || group.users?.includes(userId) === true);

export function allowedChat(chat: { id: number; type: string }, userId?: number): boolean {
  if (!userId) return false;
  if (chat.type === "private") return telegram.allowed.has(userId) && chat.id === userId;
  return (chat.type === "supergroup" || chat.type === "group") && groupAllows(groupFor(chat.id), userId);
}

export function saveGroups(groups: Group[], file = groupFile): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(groups, null, 2) + "\n", { mode: 0o600 });
  try {
    readGroups(tmp);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export type Candidate = Pick<Group, "chatId" | "title" | "forum">;
const inbox = path.join(RUN_DIR, "group-inbox");

export function rememberChat(chat: { id: number; title?: string; is_forum?: boolean }, present: boolean): void {
  if (!validChatId(chat.id)) return;
  const file = path.join(inbox, chat.id + ".json");
  if (!present) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const item: Candidate = { chatId: chat.id, title: chat.title || String(chat.id), forum: !!chat.is_forum };
  fs.writeFileSync(file + ".tmp", JSON.stringify(item), { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}

export function candidates(groups: Group[]): Candidate[] {
  if (!fs.existsSync(inbox)) return [];
  const found: Candidate[] = [];
  for (const f of fs.readdirSync(inbox)) {
    if (!f.endsWith(".json")) continue;
    const chat: Candidate = JSON.parse(fs.readFileSync(path.join(inbox, f), "utf8"));
    if (!groups.some(g => g.chatId === chat.chatId)) found.push(chat);
  }
  return found;
}
