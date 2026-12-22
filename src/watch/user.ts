// Чаты аккаунта пользователя: user.py держит соединение Telethon и печатает новые сообщения.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { errorMessage } from "../util.ts";
import type { ChatMessage, Feed } from "./feed.ts";

const RESTART_MS = 30_000;

// Ошибки чтения для админки: общая для соединения и по чатам.
export interface UserStatus {
  error: string | null;
  chats: Record<string, string>;
}

type Row = { chat: number } & ({ top: number } | (Omit<ChatMessage, "media" | "replyTo"> & { media: string | null; replyTo: number | null }));

// Python из окружения telegram-mcp: там установлен Telethon.
export function telethonPython(): string {
  const config = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude.json"), "utf8"));
  return path.join(path.dirname(fs.realpathSync(config.mcpServers["telegram-user"].command)), "python");
}

export function onUserRow(feeds: Feed[], row: Row): void {
  for (const feed of feeds) {
    if (feed.entry.chat !== row.chat) continue;
    if ("top" in row) feed.baseline({ id: row.top });
    else feed.add({ id: row.id, name: row.name, text: row.text, media: row.media ?? undefined, replyTo: row.replyTo ?? undefined, own: row.own, mentioned: row.mentioned });
  }
}

// Самый ранний прочитанный id на чат; null — чат ещё ни разу не читали.
export function startIds(feeds: Feed[]): Record<string, number | null> {
  const ids: Record<string, number | null> = {};
  for (const feed of feeds) {
    const id = feed.cursor()?.id ?? null;
    const known = ids[feed.entry.chat] ?? null;
    ids[feed.entry.chat] = known === null || id === null ? known ?? id : Math.min(known, id);
  }
  return ids;
}

export function watchUser(feeds: Feed[], onStatus: (s: UserStatus) => void): () => void {
  const status: UserStatus = { error: "подключаюсь к Telegram", chats: {} };
  onStatus(status);
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const again = (reason: string) => {
    if (stopped) return;
    console.error(`[watch user] ${reason}, перезапуск через ${RESTART_MS / 1000} с`);
    status.error = reason;
    onStatus(status);
    timer = setTimeout(start, RESTART_MS);
  };
  function start(): void {
    status.chats = {};
    try {
      const p = spawn(telethonPython(), ["-I", path.join(import.meta.dirname, "user.py")], { stdio: ["pipe", "pipe", "inherit"] });
      child = p;
      p.once("error", (e) => again(errorMessage(e)));
      p.once("exit", (code) => again(`user.py завершился (${code})`));
      p.stdin.on("error", () => {});
      p.stdin.write(JSON.stringify(startIds(feeds)) + "\n");
      createInterface({ input: p.stdout }).on("line", (line) => {
        if (stopped) return;
        try {
          const row = JSON.parse(line);
          if (!("error" in row)) return onUserRow(feeds, row);
          if (row.chat === undefined) status.error = row.error;
          else if (row.error) status.chats[row.chat] = row.error;
          else delete status.chats[row.chat];
          onStatus(status);
        } catch (e) {
          console.error(`[watch user] ${errorMessage(e)}`);
        }
      });
    } catch (e) {
      again(errorMessage(e));
    }
  }
  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    child?.kill();
  };
}
