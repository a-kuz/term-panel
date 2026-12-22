// Мониторинг чатов: правила run/watch.json доставляют сообщения произвольных чатов в разговоры бота.
// Источники будят службу событиями, claude получает готовую пачку тем же вводом, что и сообщения пользователя.
import fs from "node:fs";
import * as core from "../core/index.ts";
import { groupFor } from "../groups.ts";
import { errorMessage, fileSize, readSlice } from "../util.ts";
import { runListener, watchLog } from "./bot-log.ts";
import { CONFIG_PATH, entriesOf, readRules, type Entry } from "./config.ts";
import { Feed, type Attempt, type FeedState } from "./feed.ts";
import { STATE_PATH, STATUS_PATH, type WatchStatus } from "./status.ts";
import { watchUser, type UserStatus } from "./user.ts";


// Текст пачки в транскрипте claude, записанном после начала доставки.
export function landed(attempt: Attempt, transcript: string | null | undefined): boolean {
  if (!transcript) return false;
  const from = transcript === attempt.transcript ? attempt.from : 0;
  const size = fileSize(transcript) ?? 0;
  return size > from && readSlice(transcript, from, size - from).includes(JSON.stringify(attempt.text).slice(1, -1));
}

function groupEnabled(target: string): boolean {
  const chat = Number(target.split("_")[0]);
  return chat > 0 || groupFor(chat)?.enabled === true;
}

export function startWatch(): void {
  let states: Record<string, FeedState>;
  try {
    states = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : {};
  } catch (e) {
    console.error(`[watch] ${STATE_PATH}: ${errorMessage(e)}; чаты не читаю`);
    return;
  }
  const write = (file: string, data: object) => {
    fs.writeFileSync(file + ".tmp", JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  };
  const saveStates = () => write(STATE_PATH, states);
  let user: UserStatus | undefined;
  let configError: string | undefined;
  let statusTimer: NodeJS.Timeout | undefined;
  const changed = () => {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      const status: WatchStatus = { pid: process.pid, configError, connection: user?.error ?? undefined, feeds: {} };
      for (const [key, f] of feeds) {
        status.feeds[key] = { waiting: f.waiting, problem: (f.entry.source === "user" && user?.chats[f.entry.chat]) || f.problem };
      }
      try {
        write(STATUS_PATH, status);
      } catch (e) {
        console.error(`[watch] ${errorMessage(e)}`);
      }
    }, 300);
  };
  const feeds = new Map<string, Feed>();
  const createFeed = (entry: Entry): Feed => {
    const { key } = entry;
    // Разговор берётся из текущих настроек: правило могут перенаправить.
    const target = () => feeds.get(key)?.entry.target ?? entry.target;
    const transcript = () => core.conversation(target())?.transcript ?? null;
    return new Feed(entry, states[key], {
      accepts: async () => groupEnabled(target()) && core.acceptsInput(target()),
      send: (text) => core.send(target(), text),
      mark: () => {
        const file = transcript();
        return { transcript: file, from: file ? (fileSize(file) ?? 0) : 0 };
      },
      landed: (attempt) => landed(attempt, transcript()),
      save: (state) => {
        states[key] = state;
        saveStates();
      },
      changed,
    });
  };
  let stops: (() => void)[] = [];
  let sources = "";

  const sync = () => {
    const entries = new Map(entriesOf(readRules()).map((e) => [e.key, e]));
    for (const [key, f] of feeds) {
      if (entries.has(key)) continue;
      f.close();
      feeds.delete(key);
    }
    // Убранный чат забывается: добавленный снова начинается с новых сообщений.
    const stale = Object.keys(states).filter((key) => !entries.has(key));
    for (const key of stale) delete states[key];
    if (stale.length) saveStates();
    for (const [key, entry] of entries) {
      const known = feeds.get(key);
      if (known) known.entry = entry;
      else feeds.set(key, createFeed(entry));
    }

    const wanted = JSON.stringify([...entries.values()].map((e) => [e.key, e.log, e.listener]));
    if (wanted === sources) return;
    sources = wanted;
    for (const stop of stops) stop();
    stops = [];
    const userFeeds: Feed[] = [];
    user = undefined;
    const listeners = new Map<string, string>();
    for (const f of feeds.values()) {
      if (f.entry.source === "user") userFeeds.push(f);
      else {
        stops.push(watchLog(f, f.entry.log));
        if (f.entry.listener) listeners.set(f.entry.listener, f.entry.log);
      }
    }
    for (const [script, log] of listeners) stops.push(runListener(script, log));
    if (userFeeds.length) stops.push(watchUser(userFeeds, (s) => {
      user = s;
      changed();
    }));
    console.error(`[watch] чатов: ${feeds.size}`);
  };
  const safeSync = () => {
    try {
      sync();
      configError = undefined;
    } catch (e) {
      configError = errorMessage(e);
      console.error(`[watch] ${CONFIG_PATH}: ${errorMessage(e)}; работают прежние правила`);
    }
    changed();
  };
  safeSync();
  fs.watchFile(CONFIG_PATH, { interval: 2000 }, safeSync);
}
