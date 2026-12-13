// REST панели: список tmux-сессий и последних папок, создание и удаление, клавиши, прокрутка, снимок экрана.
import type http from "node:http";
import { PANEL_DEFAULT_DIR } from "../config.ts";
import { recentWorkDirs } from "../core/history.ts";
import { inCopyMode, killSession, sendKeys, sessionTarget, tmux } from "../tmux.ts";
import { errorMessage, expandHome, isDir } from "../util.ts";

const NAME_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const KEYS = new Set(["Enter", "C-b", "C-c", "C-d", "C-z", "C-l", "C-r", "C-a", "C-e", "C-u", "C-w", "Tab", "BTab", "Escape", "Up", "Down", "Left", "Right", "PPage", "NPage", "Home", "End", "BSpace", "y", "n", "q"]);

export interface TmuxSession {
  name: string;
  windows: number;
  created: number;
  attached: number;
  activity: number;
  cwd: string;
  command: string;
}

export function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const isJson = typeof body !== "string";
  res.writeHead(status, { "content-type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

export function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 64 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new Error("invalid json"));
      }
    });
    req.on("error", reject);
  });
}

async function listSessions(): Promise<TmuxSession[]> {
  const fmt = ["#{session_name}", "#{session_windows}", "#{session_created}", "#{session_attached}", "#{session_activity}", "#{pane_current_path}", "#{pane_current_command}"].join("\t");
  let out;
  try {
    out = await tmux(["list-sessions", "-F", fmt]);
  } catch (e) {
    if (/no server running|error connecting/i.test(errorMessage(e))) return [];
    throw e;
  }
  return out.trim().split("\n").filter(Boolean).map((line) => {
    const [name, windows, created, attached, activity, cwd, command] = line.split("\t");
    return { name, windows: Number(windows), created: Number(created) * 1000, attached: Number(attached), activity: Number(activity) * 1000, cwd, command };
  }).sort((a, b) => b.activity - a.activity);
}

async function createSession(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const body = await readJson(req);
  const name = String(body.name ?? "").trim();
  if (!NAME_RE.test(name)) return send(res, 400, { error: "Имя: латиница, цифры, _ . - (до 40 символов)" });
  const cwd = expandHome(String(body.cwd ?? "").trim());
  if (!isDir(cwd)) return send(res, 400, { error: `Папки ${cwd} нет` });
  await tmux(["new-session", "-d", "-s", name, "-c", cwd, "-x", "120", "-y", "40"]);
  const command = String(body.command ?? "").trim();
  if (command) {
    await tmux(["send-keys", "-t", sessionTarget(name), "-l", command]);
    await sendKeys(sessionTarget(name), ["Enter"]);
  }
  send(res, 201, { ok: true, name });
}

// Прокрутка истории tmux: вверх входит в copy-mode (-e выходит из него, когда история долистана до низа).
async function scroll(target: string, lines: number): Promise<void> {
  if (lines > 0) {
    await tmux(["copy-mode", "-e", "-t", target]);
    await tmux(["send-keys", "-t", target, "-X", "-N", String(lines), "scroll-up"]);
  } else if (lines < 0 && (await inCopyMode(target))) {
    await tmux(["send-keys", "-t", target, "-X", "-N", String(-lines), "scroll-down"]);
  }
}

export async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "sessions", имя?, действие?]
  if (parts[1] === "dirs" && parts.length === 2 && req.method === "GET") {
    return send(res, 200, { dirs: recentWorkDirs().slice(0, 20).map((d) => d.full), default: PANEL_DEFAULT_DIR });
  }
  if (parts[1] !== "sessions") return send(res, 404, { error: "not found" });

  if (parts.length === 2) {
    if (req.method === "GET") return send(res, 200, { sessions: await listSessions() });
    if (req.method === "POST") return createSession(req, res);
    return send(res, 405, { error: "method not allowed" });
  }

  const name = decodeURIComponent(parts[2]);
  if (!NAME_RE.test(name)) return send(res, 400, { error: "bad session name" });
  const target = sessionTarget(name);
  const action = `${req.method} ${parts[3] ?? ""}`;

  if (parts.length === 3 && req.method === "DELETE") {
    await killSession(name);
    return send(res, 200, { ok: true });
  }
  if (action === "POST send") {
    const body = await readJson(req);
    const keys = Array.isArray(body.keys) ? body.keys.map(String) : [];
    const bad = keys.find((k) => !KEYS.has(k));
    if (bad) return send(res, 400, { error: `key ${bad} is not allowed` });
    if (keys.length) await sendKeys(target, keys);
    return send(res, 200, { ok: true });
  }
  if (action === "POST scroll") {
    const body = await readJson(req);
    await scroll(target, Math.max(-500, Math.min(500, Math.trunc(Number(body.lines) || 0))));
    return send(res, 200, { ok: true });
  }
  if (action === "GET screen") {
    const text = await tmux(["capture-pane", "-p", "-J", "-t", target, "-S", "-200"]);
    return send(res, 200, { text: text.replace(/\s+$/, "") });
  }
  send(res, 404, { error: "not found" });
}
