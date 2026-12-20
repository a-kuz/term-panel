// Терминалы rex. Полный id блока принимается и как адрес его сессии.
import { execFile } from "node:child_process";
import { REX_BIN } from "./config.ts";
import { sleep } from "./util.ts";

export interface Terminal {
  // Завершившаяся программа закрывает блок, а пустая сессия остаётся: закрывать надо по её id.
  session: string;
  block: string;
  // Процесс, с которым блок создан. После перезапуска сервера rex в том же блоке работает уже другой.
  pid: number;
}

const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT|TMUX|REX_)/.test(k)));
const NOT_FOUND = 3;

class NotFound extends Error {}

function rex(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(REX_BIN, args, { timeout: 10_000, maxBuffer: 256 * 1024 * 1024, env: CHILD_ENV }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const message = (stderr || err.message).trim();
      reject(err.code === NOT_FOUND ? new NotFound(message) : new Error(message));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

const at = (block: string) => ["-s", block, "-b", block];

// pid программы блока; null, если блока нет или программа завершилась. Недоступный сервер — исключение.
async function blockPid(block: string): Promise<number | null> {
  try {
    const { child } = JSON.parse(await rex(["block", "call", ...at(block), "process"])) as { child: { pid: number } | null };
    return child?.pid ?? null;
  } catch (e) {
    if (e instanceof NotFound) return null;
    throw e;
  }
}

export const isRunning = async (t: Terminal) => (await blockPid(t.block)) === t.pid;

interface NewTerminal {
  label: string;
  cwd: string;
  env: Record<string, string>;
  columns: number;
  rows: number;
  command: string[];
}

export async function createTerminal(o: NewTerminal): Promise<Terminal> {
  const created = JSON.parse(await rex(["new", o.label, "-c", o.cwd, "--json",
    ...Object.entries(o.env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), "--", ...o.command,
  ])) as { session_id: string; initial_windows: { block_ids: string[] }[] };
  const block = created.initial_windows[0].block_ids[0];
  const pid = await blockPid(block);
  if (pid === null) {
    await killSession(created.session_id);
    throw new Error("программа завершилась сразу после запуска");
  }
  await rex(["block", "call", ...at(block), "resize", JSON.stringify({ columns: o.columns, rows: o.rows })]);
  return { session: created.session_id, block, pid };
}

// Закрывает сессию; уже закрытая — не ошибка.
export async function killSession(session: string): Promise<void> {
  try {
    await rex(["kill", session]);
  } catch (e) {
    if (!(e instanceof NotFound)) throw e;
  }
}

export const renameSession = (block: string, label: string) => rex(["session", "rename", block, label]);

export async function sessionLabel(block: string): Promise<string> {
  return (JSON.parse(await rex(["session", "inspect", block, "--json"])) as { label: string }).label;
}

// Последние lines строк терминала без хвостовых пробелов и пустых строк подряд.
export async function capture(block: string, lines = 40): Promise<string> {
  const text = await rex(["capture", ...at(block), "--trim", "--unwrap"]);
  const all = text.trimEnd().split("\n").slice(-lines).map((l) => l.trimEnd());
  return all.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
}

const KEY_NAMES: Record<string, string> = {
  enter: "enter", escape: "escape", esc: "escape", tab: "tab", btab: "shift+tab", space: "space", bspace: "backspace",
  up: "up", down: "down", left: "left", right: "right", home: "home", end: "end", dc: "delete", delete: "delete",
  ppage: "page_up", pageup: "page_up", pgup: "page_up", npage: "page_down", pagedown: "page_down", pgdn: "page_down",
};
const MODIFIERS: Record<string, string> = { c: "ctrl", m: "alt", s: "shift" };

// Клавиша в записи /keys (C-c, S-Tab, Up) в записи rex; null — обычный текст.
export function rexKey(key: string): string | null {
  const m = key.match(/^((?:[CMS]-)*)(.+)$/i);
  if (!m) return null;
  const mods = m[1].toLowerCase().split("-").filter(Boolean).map((x) => MODIFIERS[x]);
  const name = KEY_NAMES[m[2].toLowerCase()] ?? (/^f\d{1,2}$/i.test(m[2]) ? m[2].toLowerCase() : null);
  if (name) return [...mods, name].join("+");
  return mods.length && m[2].length === 1 ? [...mods, m[2].toLowerCase()].join("+") : null;
}

export async function sendKeys(block: string, keys: string[]): Promise<void> {
  for (const key of keys) {
    const named = rexKey(key);
    if (named) await rex(["send-key", ...at(block), named]);
    else await rex(["send", ...at(block)], key);
  }
}

// Вставка через bracketed paste: многострочный текст попадает в claude одним сообщением.
export async function paste(block: string, text: string): Promise<void> {
  await rex(["api", "call", "-s", block, "block.event", "-"], JSON.stringify({ block_id: block, event: { type: "paste", payload: { text } } }));
  await sleep(200);
  await sendKeys(block, ["Enter"]);
}
