import { execFile } from "node:child_process";
import { TMUX, sleep } from "./config.js";
import { paneTarget } from "./state.js";

const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT|TMUX)/.test(k)));

export function tmux(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(TMUX, args, { timeout: 10_000, env: CHILD_ENV }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

export async function hasSession(name) {
  try { await tmux(["has-session", "-t", `=${name}`]); return true; } catch { return false; }
}

export async function capture(target, lines = 40) {
  const text = await tmux(["capture-pane", "-p", "-J", "-t", target]);
  const all = text.replace(/\s+$/, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  return all.slice(-lines).join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
}

async function leaveCopyMode(target) {
  const inMode = (await tmux(["display-message", "-p", "-t", target, "#{pane_in_mode}"])).trim() === "1";
  if (inMode) await tmux(["send-keys", "-t", target, "-X", "cancel"]);
}

// Вставка через bracketed paste: многострочный текст попадает в claude одним сообщением.
export async function typeText(thread, text) {
  const target = paneTarget(thread);
  await leaveCopyMode(target);
  const buf = `tg-${thread}-${Date.now()}`;
  await tmux(["load-buffer", "-b", buf, "-"], text);
  await tmux(["paste-buffer", "-p", "-d", "-b", buf, "-t", target]);
  await sleep(200);
  await tmux(["send-keys", "-t", target, "Enter"]);
}

export const sendKeys = (thread, keys) => tmux(["send-keys", "-t", paneTarget(thread), ...keys]);
