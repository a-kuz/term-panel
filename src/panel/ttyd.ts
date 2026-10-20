// ttyd на unix-сокете: живой терминал tmux-сессии в браузере. Панель проксирует к нему HTTP и WebSocket.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { ROOT, RUN_DIR, TTYD_BIN } from "../config.ts";

const SOCKET = path.join(RUN_DIR, "ttyd.sock");

let ttyd: ChildProcess | null = null;

// base — путь терминала в панели; ttyd запускает attach.sh с именем сессии из ?arg=.
export function startTtyd(base: string): void {
  fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  fs.rmSync(SOCKET, { force: true });
  const child = spawn(TTYD_BIN, [
    "-i", SOCKET,
    "-b", base,
    "-W", "-a",
    "-t", "disableLeaveAlert=true",
    "-t", "titleFixed=terminal",
    "/bin/sh", path.join(ROOT, "attach.sh"),
  ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PATH: `/opt/homebrew/bin:${process.env.PATH}` } });
  child.stderr?.on("data", (d: Buffer) => {
    const s = d.toString();
    if (/error|fail/i.test(s)) process.stderr.write(`[ttyd] ${s}`);
  });
  child.on("exit", (code) => {
    console.error(`[ttyd] exited with ${code}, restarting in 1s`);
    ttyd = null;
    setTimeout(() => startTtyd(base), 1000);
  });
  ttyd = child;
}

export function stopTtyd(): void {
  if (!ttyd) return;
  ttyd.removeAllListeners("exit");
  ttyd.kill();
}

export function proxyHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
  const upstream = http.request({ socketPath: SOCKET, method: req.method, path: req.url, headers: req.headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end("terminal backend unavailable");
  });
  req.pipe(upstream);
}

export function proxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
  const upstream = net.connect(SOCKET, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => {
    upstream.destroy();
    socket.destroy();
  };
  upstream.on("error", close);
  socket.on("error", close);
}
