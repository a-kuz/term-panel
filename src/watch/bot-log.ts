// Журнал слушателя бота (events.log): строка на сообщение, переводы строк записаны как « ⏎ ».
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { errorMessage, fileSize, readLines } from "../util.ts";
import type { ChatMessage, Feed } from "./feed.ts";

const LINE = /^\[\d\d:\d\d\] chat=(-?\d+) id=(\d+) (.*?)( \(edit\))?(?: reply_to=(\d+))?(?: \[(voice|video_note|video|photo|document|audio|sticker)\])?(?:: (.*))?$/;
const LISTENER_RETRY_MS = 60_000;

export function parseLogLine(line: string): (ChatMessage & { chat: number }) | null {
  const m = line.match(LINE);
  if (!m) return null;
  return {
    chat: Number(m[1]), id: Number(m[2]), name: m[3], edited: !!m[4],
    replyTo: m[5] ? Number(m[5]) : undefined, media: m[6], text: (m[7] ?? "").replaceAll(" ⏎ ", "\n"),
  };
}

// Новые строки журнала начиная с позиции feed.
export class LogReader {
  private feed: Feed;
  private file: string;
  private pos: number;

  constructor(feed: Feed, file: string) {
    this.feed = feed;
    this.file = file;
    if (!feed.state) {
      const { lines, pos } = readLines(file, 0);
      const ids = lines.map(parseLogLine).filter((m) => m?.chat === feed.entry.chat).map((m) => m!.id);
      feed.baseline({ id: Math.max(0, ...ids), pos });
    }
    this.pos = feed.cursor()?.pos ?? 0;
  }

  read(): void {
    const size = fileSize(this.file);
    if (size === null) return;
    // Журнал начат заново: повторы отсекаются по id, правки уже доставленных сообщений — тоже.
    const known = size < this.pos ? (this.feed.cursor()?.id ?? 0) : null;
    if (known !== null) this.pos = 0;
    let pos = this.pos;
    const read = readLines(this.file, pos);
    for (const line of read.lines) {
      pos += Buffer.byteLength(line) + 1;
      const m = parseLogLine(line);
      if (m?.chat !== this.feed.entry.chat || (known !== null && m.id <= known)) continue;
      this.feed.add({ ...m, pos });
    }
    this.pos = read.pos;
  }
}

// События папки, а не файла: журнал может появиться позже или быть пересоздан.
export function watchLog(feed: Feed, file: string): () => void {
  const reader = new LogReader(feed, file);
  const read = () => {
    try {
      reader.read();
    } catch (e) {
      console.error(`[watch ${feed.entry.label}] ${errorMessage(e)}`);
    }
  };
  let watcher: fs.FSWatcher | undefined;
  let timer: NodeJS.Timeout | undefined;
  const open = () => {
    const again = (e: unknown) => {
      console.error(`[watch ${feed.entry.label}] ${errorMessage(e)}`);
      watcher?.close();
      timer = setTimeout(open, 10_000);
    };
    try {
      watcher = fs.watch(path.dirname(file), read);
      watcher.on("error", again);
    } catch (e) {
      return again(e);
    }
    read();
  };
  open();
  return () => {
    clearTimeout(timer);
    watcher?.close();
  };
}

// Слушатель сам следит, чтобы его копия была одна (poll.lock): лишняя сразу завершается, поэтому
// запуск повторяется, и после смерти чужой копии журнал пишет своя.
export function runListener(script: string, log: string): () => void {
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const start = () => {
    let out: number | undefined;
    const again = () => {
      if (!stopped) timer = setTimeout(start, LISTENER_RETRY_MS);
    };
    try {
      out = fs.openSync(path.join(path.dirname(log), "daemon.log"), "a");
      child = spawn("python3", ["-u", script, "--daemon"], { stdio: ["ignore", out, out] });
      child.once("error", (e) => {
        console.error(`[watch listener] ${errorMessage(e)}`);
        again();
      });
      child.once("exit", again);
    } catch (e) {
      console.error(`[watch listener] ${errorMessage(e)}`);
      again();
    } finally {
      if (out !== undefined) fs.closeSync(out);
    }
  };
  start();
  return () => {
    stopped = true;
    clearTimeout(timer);
    child?.kill();
  };
}
