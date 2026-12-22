// Файлы, по которым админка видит работу мониторинга: пишет бот, читает панель.
import fs from "node:fs";
import path from "node:path";
import { RUN_DIR } from "../config.ts";
import type { FeedState } from "./feed.ts";

export const STATE_PATH = path.join(RUN_DIR, "watch-state.json");
export const STATUS_PATH = path.join(RUN_DIR, "watch-status.json");

export interface WatchStatus {
  // Процесс бота, который ведёт мониторинг.
  pid: number;
  configError?: string;
  // Ошибка соединения с Telegram.
  connection?: string;
  feeds: Record<string, { waiting: number; problem?: string }>;
}

const read = <T>(file: string): T | null => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) as T : null);

export const readStates = () => read<Record<string, FeedState>>(STATE_PATH) ?? {};
export const readStatus = () => read<WatchStatus>(STATUS_PATH);
