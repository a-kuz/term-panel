import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHome } from "./util.ts";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const RUN_DIR = path.join(ROOT, "run");
export const PLUGIN_DIR = path.join(ROOT, "cc-plugin");
export const PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects");
export const REGISTRY_DIR = path.join(os.homedir(), ".claude", "sessions");

function readEnvFile(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const env: Record<string, string> = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

// Значения из bot.env перекрывают окружение: в ~/.config/secrets.env есть свой BOT_TOKEN.
const env: Record<string, string | undefined> = { ...process.env, ...readEnvFile(path.join(ROOT, "bot.env")) };

export const REX_BIN = env.REX_BIN || path.join(os.homedir(), "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex");
export const TMUX_BIN = env.TMUX_BIN || "/opt/homebrew/bin/tmux";
export const TTYD_BIN = env.TTYD_BIN || "/opt/homebrew/bin/ttyd";
export const SHELL = env.SHELL || "/bin/zsh";
export const PUBLIC_HOST = env.PUBLIC_HOST || "term.a-kuz.online";
export const PANEL_PORT = Number(env.PORT || 7682);

export const DEFAULT_CWD = expandHome(env.DEFAULT_CWD || "~");
export const DEFAULT_LAUNCH = env.LAUNCH || "claude";
export const WS_DIR = expandHome(env.WS_DIR || "~/ws");
export const PANEL_DEFAULT_DIR = expandHome(env.PANEL_DEFAULT_DIR || "~/ws/dostavka");
// Узкий терминал: экран и кнопки читаются с телефона.
export const TERM_COLUMNS = Number(env.TERM_COLUMNS || 60);
export const TERM_ROWS = Number(env.TERM_ROWS || 50);

export const telegram = {
  token: env.BOT_TOKEN ?? "",
  chatId: Number(env.CHAT_ID),
  allowed: new Set((env.ALLOWED_USERS ?? "").split(",").map((s) => Number(s.trim())).filter(Boolean)),
};
