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
const COOKIE = "tp_session";
const SESSION_DAYS = 30;
const NAME_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const KEYS = new Set(["Enter", "C-c", "C-d", "C-z", "C-l", "C-r", "C-a", "C-e", "C-u", "C-w", "Tab", "BTab", "Escape", "Up", "Down", "Left", "Right", "PPage", "NPage", "Home", "End", "BSpace", "y", "n", "q"]);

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
  if (!fs.existsSync(CONFIG_PATH)) {
    const cfg = {
      prefix: nanoid(),
      password: crypto.randomBytes(12).toString("base64url"),
      secret: crypto.randomBytes(32).toString("hex"),
    };
    saveConfig(cfg);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  if (!cfg.prefix) { cfg.prefix = nanoid(); saveConfig(cfg); }
  return cfg;
}

const PUBLIC_HOST = process.env.PUBLIC_HOST || "term.a-kuz.online";

// Команды обслуживания: смена пароля и ссылки выходят из всех устройств (меняется secret);
// сервер перечитывает config.json только при старте, поэтому после них нужен перезапуск.
const command = process.argv[2];
if (command === "set-password" || command === "new-link" || command === "link") {
  const cfg = loadConfig();
  if (command === "set-password") {
    const pw = process.argv[3];
    if (!pw || pw.length < 8) { console.error("usage: node server.js set-password <min 8 chars>"); process.exit(2); }
    cfg.password = pw;
  }
  if (command === "new-link") cfg.prefix = nanoid();
  if (command !== "link") { cfg.secret = crypto.randomBytes(32).toString("hex"); saveConfig(cfg); }
  console.log(`https://${PUBLIC_HOST}/${cfg.prefix}/`);
  process.exit(0);
}

const config = loadConfig();
const BASE = `/${config.prefix}`;

// --- auth ---

function sign(value) {
  return crypto.createHmac("sha256", config.secret).update(value).digest("base64url");
}

function issueToken() {
  const exp = String(Date.now() + SESSION_DAYS * 86400_000);
  return `${exp}.${sign(exp)}`;
}

function validToken(token) {
  if (!token) return false;
  const [exp, mac] = token.split(".");
  if (!exp || !mac) return false;
  const expected = sign(exp);
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return false;
  return Number(exp) > Date.now();
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function authed(req) {
  return validToken(cookies(req)[COOKIE]);
}

function clientIp(req) {
  return req.headers["cf-connecting-ip"] || req.socket.remoteAddress || "?";
}

// Запросы, меняющие состояние, и WebSocket принимаются только со своей страницы.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return req.method === "GET";
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const failures = new Map(); // ip -> { count, until }
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

function locked(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (f.until && f.until > Date.now()) return true;
  if (f.until) failures.delete(ip);
  return false;
}

function recordFailure(ip) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= MAX_FAILURES) { f.until = Date.now() + LOCK_MS; f.count = 0; }
  failures.set(ip, f);
}

function passwordMatches(pw) {
  const a = crypto.createHash("sha256").update(String(pw)).digest();
  const b = crypto.createHash("sha256").update(config.password).digest();
  return crypto.timingSafeEqual(a, b);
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
    "-t", "fontSize=13",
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
  const upstream = http.request({ socketPath: TTYD_SOCKET, method: req.method, path: req.url, headers: { ...req.headers, cookie: "" } }, (up) => {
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
      if (req.rawHeaders[i].toLowerCase() === "cookie") continue;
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

function serveStatic(res, pathname) {
  const [file, type] = STATIC[pathname];
  const body = fs.readFileSync(path.join(ROOT, "public", file));
  res.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
  res.end(body);
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]

  if (req.method === "POST" && url.pathname === "/api/login") {
    const ip = clientIp(req);
    if (locked(ip)) return send(res, 429, { error: "Слишком много попыток, подождите 15 минут" });
    const body = await readJson(req);
    if (!passwordMatches(body.password || "")) {
      recordFailure(ip);
      console.error(`[auth] failed login from ${ip}`);
      return send(res, 401, { error: "Неверный пароль" });
    }
    failures.delete(ip);
    console.error(`[auth] login from ${ip}`);
    return send(res, 200, { ok: true }, {
      "set-cookie": `${COOKIE}=${issueToken()}; Path=${BASE}/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`,
    });
  }

  if (req.method === "POST" && url.pathname === "/api/logout") {
    return send(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=; Path=${BASE}/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
  }

  if (!authed(req)) return send(res, 401, { error: "unauthorized" });

  if (req.method === "GET" && url.pathname === "/api/me") return send(res, 200, { ok: true });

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
    if (typeof body.text === "string" && body.text.length) {
      await tmux(["send-keys", "-t", target, "-l", body.text]);
      if (body.enter !== false) await tmux(["send-keys", "-t", target, "Enter"]);
    }
    if (Array.isArray(body.keys)) {
      for (const k of body.keys) {
        if (!KEYS.has(k)) return send(res, 400, { error: `key ${k} is not allowed` });
      }
      if (body.keys.length) await tmux(["send-keys", "-t", target, ...body.keys]);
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
    if (url.pathname === "/tty" || url.pathname.startsWith("/tty/")) {
      if (!authed(req)) return send(res, 401, "unauthorized");
      return proxyHttp(req, res);
    }
    send(res, 404, "not found");
  } catch (e) {
    console.error(`[api] ${req.method} ${url.pathname}: ${e.message}`);
    if (!res.headersSent) send(res, 500, { error: e.message });
    else res.end();
  }
});

server.on("upgrade", (req, socket, head) => {
  if (!req.url.startsWith(`${BASE}/tty/`) || !authed(req) || !sameOrigin(req)) {
    socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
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
