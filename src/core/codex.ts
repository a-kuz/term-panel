// Процесс темы в терминале rex. Текст из Telegram приходит по локальному сокету, из панели — со stdin.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { RUN_DIR } from "../config.ts";
import { errorMessage } from "../util.ts";

export function socketFile(session: string): string {
  return path.join(RUN_DIR, `cx-${session}.sock`);
}

export function codexInput(session: string, text: string | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketFile(session));
    socket.on("error", reject);
    socket.on("connect", () => socket.end(JSON.stringify({ text })));
    socket.on("data", () => resolve());
    socket.on("end", () => reject(new Error("Codex не принял сообщение")));
  });
}

export function codexArgs(thread: string | null): string[] {
  return ["exec", "--json", "--skip-git-repo-check", "--disable", "memories", ...(thread ? ["resume", thread] : []), "-"];
}

async function main(): Promise<void> {
  const session = process.argv[2];
  const id = process.env.CCBOT_CONV;
  const hooks = process.env.CCBOT_HOOKS;
  if (!id || !hooks || !/^[a-f0-9-]{36}$/.test(session)) throw new Error("Нет параметров сессии Codex");
  const file = socketFile(session);
  const threadPath = path.join(RUN_DIR, `cx-${session}.thread`);
  let thread = fs.existsSync(threadPath) ? fs.readFileSync(threadPath, "utf8").trim() : null;
  let active: ChildProcess | undefined;
  let queue = Promise.resolve();
  function hook(hook_event_name: string, data: object = {}): void {
    fs.appendFileSync(hooks!, id + "\t" + JSON.stringify({ hook_event_name, codex: true, session_id: session, ...data }) + "\n", { mode: 0o600 });
  }

  function post(message: string): void {
    console.log("\n" + message + "\n");
    hook("CodexMessage", { message });
  }

  async function turn(text: string): Promise<void> {
    hook("UserPromptSubmit");
    try {
      if (text.trim() === "/clear") {
        thread = null;
        fs.rmSync(threadPath, { force: true });
        post("Новый диалог Codex.");
        return;
      }
      const rename = text.trim() === "/rename";
      if (text.startsWith("/rename ")) {
        hook("CodexTitle", { message: text.slice(8).trim() });
        return;
      }
      if (rename && !thread) {
        post("Пока нет разговора для названия темы.");
        return;
      }
      console.log("\n› " + text);
      if (!thread) hook("CodexTitle", { message: text.split("\n")[0].slice(0, 76) });
      const child = spawn("codex", codexArgs(thread), { stdio: ["pipe", "pipe", "pipe"] });
      active = child;
      let error = "", replied = false;
      const exit = new Promise<number | null>(resolve => {
        child.on("error", err => { error = errorMessage(err); });
        child.on("close", resolve);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(rename ? "Назови тему Telegram по текущему контексту нашего разговора. Ответь только коротким названием на языке разговора, одной строкой." : text);
      child.stderr.on("data", chunk => process.stderr.write(chunk));
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      let title = "";
      for await (const line of lines) {
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === "thread.started" && ev.thread_id) {
          thread = String(ev.thread_id);
          fs.writeFileSync(threadPath, thread, { mode: 0o600 });
        } else if (ev.type === "item.completed" && ev.item?.type === "agent_message" && ev.item.text) {
          if (rename) title = ev.item.text.trim();
          else post(ev.item.text);
          replied = true;
        } else if (ev.type === "item.started" && ev.item?.command) {
          console.log("$ " + ev.item.command);
        } else if (ev.type === "turn.failed" || ev.type === "error") {
          error = ev.error?.message || ev.message || "Ошибка Codex";
        }
      }
      const code = await exit;
      if (rename && code === 0 && title) hook("CodexTitle", { message: title });
      if (code !== 0 || !replied) post(child.killed ? "Ход прерван" : `⚠️ ${error || "Codex не вернул ответ. Проверьте /screen"}`);
    } finally {
      active = undefined;
      hook("Stop");
      process.stdout.write("codex › ");
    }
  }

  function submit(text: string | null) {
    if (text === null) active?.kill("SIGINT");
    else if (text.trim()) queue = queue.then(() => turn(text)).catch(e => post("⚠️ " + errorMessage(e)));
  }
  fs.rmSync(file, { force: true });
  const server = net.createServer({ allowHalfOpen: true }, socket => {
    let line = "";
    socket.setEncoding("utf8");
    socket.on("data", part => { line += part; });
    socket.on("error", () => {});
    socket.on("end", () => {
      try {
        const { text } = JSON.parse(line);
        if (text !== null && typeof text !== "string") throw new Error("bad input");
        submit(text);
        socket.end("ok");
      } catch { socket.destroy(); }
    });
  });
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  terminal.on("line", submit);
  terminal.on("SIGINT", () => submit(null));
  const stop = () => {
    active?.kill("SIGTERM");
    server.close();
    process.exit(0);
  };
  terminal.on("close", stop);
  process.on("SIGHUP", stop);
  process.on("SIGTERM", stop);
  server.listen(file, () => {
    console.log("Codex · " + process.cwd());
    process.stdout.write("codex › ");
    hook("SessionStart", { cwd: process.cwd() });
  });
}

if (import.meta.main) await main();
