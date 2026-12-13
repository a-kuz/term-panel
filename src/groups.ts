// Настройки Telegram читает бот, записывает веб-панель. Сессии тем хранятся отдельно в bot-state.json.
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_LAUNCH, RUN_DIR, telegram } from "./config.ts";

export interface Profile {
  id: string;
  name: string;
  launch: string;
  engine: "claude" | "codex" | "pi";
}

export const profiles: Profile[] = [
  { id: "default", name: "Claude", launch: DEFAULT_LAUNCH, engine: "claude" },
  { id: "au", name: "Warlock", launch: "au", engine: "claude" },
  { id: "ki", name: "Kimi · ki", launch: "ki", engine: "claude" },
  { id: "ki2", name: "Kimi · ki2", launch: "ki2", engine: "claude" },
  { id: "hui", name: "Huihui Qwen", launch: "hui", engine: "claude" },
  { id: "neon-gemini", name: "Gemini Neon", launch: "neon-gemini", engine: "claude" },
];

export interface Group {
  chatId: number;
  title: string;
  profile: string;
  enabled: boolean;
  forum?: boolean;
}

export const groupFile = path.join(RUN_DIR, "telegram-groups.json");

export const getProfile = (id: string) => profiles.find((p) => p.id === id);
export const launchName = (launch: string) => profiles.find((p) => p.launch === launch)?.name ?? "AI";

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
    || (g.forum !== undefined && typeof g.forum !== "boolean"))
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

export function allowedChat(chat: { id: number; type: string }, userId?: number): boolean {
  if (!userId || !telegram.allowed.has(userId)) return false;
  if (chat.type === "private") return chat.id === userId;
  return (chat.type === "supergroup" || chat.type === "group") && groupFor(chat.id)?.enabled === true;
}
