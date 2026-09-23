import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(ROOT, "config.json");
const RUN_DIR = path.join(ROOT, "run");
const TTYD_SOCKET = path.join(RUN_DIR, "ttyd.sock");
const PORT = Number(process.env.PORT || 7682);
const TMUX = process.env.TMUX_BIN || "/opt/homebrew/bin/tmux";
const TTYD = process.env.TTYD_BIN || "/opt/homebrew/bin/ttyd";
const NAME_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const KEYS = new Set(["Enter", "C-b", "C-c", "C-d", "C-z", "C-l", "C-r", "C-a", "C-e", "C-u", "C-w", "Tab", "BTab", "Escape", "Up", "Down", "Left", "Right", "PPage", "NPage", "Home", "End", "BSpace", "y", "n", "q"]);

// nanoid: 21 символ из алфавита A-Za-z0-9_-
function nanoid(size = 21) {
  const alphabet = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";
  const bytes = crypto.randomBytes(size);
  let id = "";
  for (let i = 0; i < size; i++) id += alphabet[bytes[i] & 63];
  return id;
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) saveConfig({ prefix: nanoid() });
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  if (!cfg.prefix) { cfg.prefix = nanoid(); saveConfig(cfg); }
  return cfg;
}

const PUBLIC_HOST = process.env.PUBLIC_HOST || "term.a-kuz.online";

// Доступ — только знание секретного префикса. new-link выдаёт новый; сервер читает config.json при старте.
const command = process.argv[2];
if (command === "new-link" || command === "link") {
  const cfg = loadConfig();
  if (command === "new-link") { cfg.prefix = nanoid(); saveConfig(cfg); }
  console.log(`https://${PUBLIC_HOST}/${cfg.prefix}/`);
  process.exit(0);
}

const config = loadConfig();
const BASE = `/${config.prefix}`;

// Запросы, меняющие состояние, и WebSocket принимаются только со своей страницы.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return req.method === "GET";
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

// --- tmux ---

function tmux(args) {
  return new Promise((resolve, reject) => {
    execFile(TMUX, args, { timeout: 5000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

async function listSessions() {
  const fmt = ["#{session_name}", "#{session_windows}", "#{session_created}", "#{session_attached}", "#{session_activity}", "#{pane_current_path}", "#{pane_current_command}"].join("\t");
  let out;
  try {
    out = await tmux(["list-sessions", "-F", fmt]);
  } catch (e) {
    if (/no server running|error connecting/i.test(e.message)) return [];
    throw e;
  }
  return out.trim().split("\n").filter(Boolean).map((line) => {
    const [name, windows, created, attached, activity, cwd, command] = line.split("\t");
    return { name, windows: Number(windows), created: Number(created) * 1000, attached: Number(attached), activity: Number(activity) * 1000, cwd, command };
  }).sort((a, b) => b.activity - a.activity);
}

function expandHome(p) {
  if (!p) return process.env.HOME;
  if (p === "~") return process.env.HOME;
  if (p.startsWith("~/")) return path.join(process.env.HOME, p.slice(2));
  return p;
}

// --- ttyd ---

let ttyd = null;

function startTtyd() {
  fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  fs.rmSync(TTYD_SOCKET, { force: true });
  ttyd = spawn(TTYD, [
    "-i", TTYD_SOCKET,
    "-b", `${BASE}/tty`,
    "-W", "-a",
    "-t", "disableLeaveAlert=true",
    "-t", "titleFixed=terminal",
    "/bin/sh", path.join(ROOT, "attach.sh"),
  ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PATH: `/opt/homebrew/bin:${process.env.PATH}` } });
  ttyd.stderr.on("data", (d) => {
    const s = d.toString();
    if (/error|fail/i.test(s)) process.stderr.write(`[ttyd] ${s}`);
  });
  ttyd.on("exit", (code) => {
    console.error(`[ttyd] exited with ${code}, restarting in 1s`);
    ttyd = null;
    setTimeout(startTtyd, 1000);
  });
}

function proxyHttp(req, res) {
  const upstream = http.request({ socketPath: TTYD_SOCKET, method: req.method, path: req.url, headers: req.headers }, (up) => {
    res.writeHead(up.statusCode, up.headers);
    up.pipe(res);
  });
  upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end("terminal backend unavailable"); });
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head) {
  const upstream = net.connect(TTYD_SOCKET, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    upstream.write(lines.join("\r\n") + "\r\n\r\n");
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => { upstream.destroy(); socket.destroy(); };
  upstream.on("error", close);
  socket.on("error", close);
}

// --- http ---

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== "string";
  res.writeHead(status, { "content-type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}); }
      catch { reject(new Error("invalid json")); }
    });
    req.on("error", reject);
  });
}

const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
};
for (const style of ["Regular", "Bold", "Italic", "BoldItalic"]) {
  STATIC[`/fonts/MesloLGSNF-${style}.woff2`] = [`fonts/MesloLGSNF-${style}.woff2`, "font/woff2", "public, max-age=31536000, immutable"];
}

function serveStatic(res, pathname) {
  const [file, type, cache = "no-cache"] = STATIC[pathname];
  const body = fs.readFileSync(path.join(ROOT, "public", file));
  res.writeHead(200, { "content-type": type, "cache-control": cache });
  res.end(body);
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]

  if (parts[1] !== "sessions") return send(res, 404, { error: "not found" });

  if (parts.length === 2) {
    if (req.method === "GET") return send(res, 200, { sessions: await listSessions() });
    if (req.method === "POST") {
      const body = await readJson(req);
      const name = String(body.name || "").trim();
      if (!NAME_RE.test(name)) return send(res, 400, { error: "Имя: латиница, цифры, _ . - (до 40 символов)" });
      const cwd = expandHome(String(body.cwd || "").trim());
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return send(res, 400, { error: `Папки ${cwd} нет` });
      const args = ["new-session", "-d", "-s", name, "-c", cwd, "-x", "120", "-y", "40"];
      await tmux(args);
      const command = String(body.command || "").trim();
      if (command) await tmux(["send-keys", "-t", `=${name}:`, "-l", command]).then(() => tmux(["send-keys", "-t", `=${name}:`, "Enter"]));
      return send(res, 201, { ok: true, name });
    }
    return send(res, 405, { error: "method not allowed" });
  }

  const name = decodeURIComponent(parts[2]);
  if (!NAME_RE.test(name)) return send(res, 400, { error: "bad session name" });
  const target = `=${name}:`;

  if (parts.length === 3 && req.method === "DELETE") {
    await tmux(["kill-session", "-t", `=${name}`]);
    return send(res, 200, { ok: true });
  }

  if (parts[3] === "send" && req.method === "POST") {
    const body = await readJson(req);
    const keys = Array.isArray(body.keys) ? body.keys : [];
    for (const k of keys) {
      if (!KEYS.has(k)) return send(res, 400, { error: `key ${k} is not allowed` });
    }
    if (keys.length) await tmux(["send-keys", "-t", target, ...keys]);
    return send(res, 200, { ok: true });
  }

  // Прокрутка истории tmux: вверх входит в copy-mode (-e выходит из него, когда история долистана до низа).
  if (parts[3] === "scroll" && req.method === "POST") {
    const body = await readJson(req);
    const lines = Math.max(-500, Math.min(500, Math.trunc(Number(body.lines) || 0)));
    if (lines > 0) {
      await tmux(["copy-mode", "-e", "-t", target]);
      await tmux(["send-keys", "-t", target, "-X", "-N", String(lines), "scroll-up"]);
    } else if (lines < 0) {
      const inMode = (await tmux(["display-message", "-p", "-t", target, "#{pane_in_mode}"])).trim() === "1";
      if (inMode) await tmux(["send-keys", "-t", target, "-X", "-N", String(-lines), "scroll-down"]);
    }
    return send(res, 200, { ok: true });
  }

  if (parts[3] === "screen" && req.method === "GET") {
    const text = await tmux(["capture-pane", "-p", "-J", "-t", target, "-S", "-200"]);
    return send(res, 200, { text: text.replace(/\s+$/, "") });
  }

  return send(res, 404, { error: "not found" });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  try {
    // Вне секретного префикса панели нет: любой другой путь отвечает одинаковым 404.
    if (url.pathname === BASE && req.method === "GET") return send(res, 308, "", { location: `${BASE}/` });
    if (!url.pathname.startsWith(`${BASE}/`)) return send(res, 404, "not found");
    url.pathname = url.pathname.slice(BASE.length);
    if (req.method !== "GET" && !sameOrigin(req)) return send(res, 403, { error: "bad origin" });
    if (STATIC[url.pathname] && req.method === "GET") return serveStatic(res, url.pathname);
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (url.pathname === "/tty" || url.pathname.startsWith("/tty/")) return proxyHttp(req, res);
    send(res, 404, "not found");
  } catch (e) {
    console.error(`[api] ${req.method} ${url.pathname}: ${e.message}`);
    if (!res.headersSent) send(res, 500, { error: e.message });
    else res.end();
  }
});

server.on("upgrade", (req, socket, head) => {
  if (!req.url.startsWith(`${BASE}/tty/`) || !sameOrigin(req)) {
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    return;
  }
  proxyUpgrade(req, socket, head);
});

startTtyd();
server.listen(PORT, "127.0.0.1", () => console.error(`term-panel on http://127.0.0.1:${PORT}${BASE}/`));

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    if (ttyd) { ttyd.removeAllListeners("exit"); ttyd.kill(); }
    process.exit(0);
  });
}
