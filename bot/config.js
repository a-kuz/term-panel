import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const RUN_DIR = path.join(ROOT, "run");
export const STATE_PATH = path.join(RUN_DIR, "bot-state.json");
export const EVENTS_PATH = path.join(RUN_DIR, "hooks.log");
export const UPLOADS_DIR = path.join(RUN_DIR, "uploads");
export const PLUGIN_DIR = path.join(ROOT, "cc-plugin");
export const PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects");
export const REGISTRY_DIR = path.join(os.homedir(), ".claude", "sessions");

function loadEnvFile(file) {
  const env = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

export function expandHome(p) {
  if (!p || p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function shortHome(p) {
  const home = os.homedir();
  return p === home ? "~" : p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
}

const ENV = { ...process.env, ...loadEnvFile(path.join(ROOT, "bot.env")) };
export const TOKEN = ENV.BOT_TOKEN;
export const CHAT_ID = Number(ENV.CHAT_ID);
export const ALLOWED = new Set(String(ENV.ALLOWED_USERS || "").split(",").map((s) => Number(s.trim())).filter(Boolean));
export const DEFAULT_CWD = expandHome(ENV.DEFAULT_CWD || "~");
export const DEFAULT_LAUNCH = ENV.LAUNCH || "claude";
export const WS_DIR = expandHome(ENV.WS_DIR || "~/ws");
export const TMUX = ENV.TMUX_BIN || "/opt/homebrew/bin/tmux";
export const SHELL = ENV.SHELL || "/bin/zsh";
export const PUBLIC_HOST = ENV.PUBLIC_HOST || "term.a-kuz.online";
// Узкий терминал: экран и кнопки читаются с телефона.
export const TMUX_WIDTH = ENV.TMUX_WIDTH || "60";
export const TMUX_HEIGHT = ENV.TMUX_HEIGHT || "50";

export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function panelLink(session) {
  try {
    const { prefix } = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
    return `https://${PUBLIC_HOST}/${prefix}/#${encodeURIComponent(session)}`;
  } catch {
    return null;
  }
}

export const terminalButton = (session) => {
  const link = panelLink(session);
  return link ? { reply_markup: { inline_keyboard: [[{ text: "🖥 Терминал", url: link }]] } } : {};
};
