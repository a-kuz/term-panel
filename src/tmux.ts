import { execFile } from "node:child_process";
import { TMUX_BIN } from "./config.ts";
import { sleep } from "./util.ts";

// Переменные claude и tmux родителя не должны попасть в новые сессии.
const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT|TMUX)/.test(k)));

export function tmux(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(TMUX_BIN, args, { timeout: 10_000, env: CHILD_ENV }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

export const sessionTarget = (name: string) => `=${name}:`;

export async function hasSession(name: string): Promise<boolean> {
  try {
    await tmux(["has-session", "-t", `=${name}`]);
    return true;
  } catch {
    return false;
  }
}

export const killSession = (name: string) => tmux(["kill-session", "-t", `=${name}`]);

// Последние lines строк экрана без хвостовых пробелов и пустых строк подряд.
export async function capture(target: string, lines = 40): Promise<string> {
  const text = await tmux(["capture-pane", "-p", "-J", "-t", target]);
  const all = text.replace(/\s+$/, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  return all.slice(-lines).join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
}

export async function inCopyMode(target: string): Promise<boolean> {
  return (await tmux(["display-message", "-p", "-t", target, "#{pane_in_mode}"])).trim() === "1";
}

export const sendKeys = (target: string, keys: string[]) => tmux(["send-keys", "-t", target, ...keys]);

// Вставка через bracketed paste: многострочный текст попадает в claude одним сообщением.
export async function paste(target: string, text: string): Promise<void> {
  if (await inCopyMode(target)) await tmux(["send-keys", "-t", target, "-X", "cancel"]);
  const buffer = `in-${process.pid}-${Date.now()}`;
  await tmux(["load-buffer", "-b", buffer, "-"], text);
  await tmux(["paste-buffer", "-p", "-d", "-b", buffer, "-t", target]);
  await sleep(200);
  await sendKeys(target, ["Enter"]);
}
