// Терминалы rex: сессия на группу разговоров, вкладка на разговор. Полный id блока принимается и как адрес его сессии.
import { execFile } from "node:child_process";
import { REX_BIN } from "./config.ts";
import { sleep } from "./util.ts";

export interface Terminal {
  session: string;
  // Вкладка разговора в сессии группы.
  window: string;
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

// Блок на месте, а процесс в нём другой: сервер rex перезапускался (обновление) и поднял в блоке оболочку.
export async function wasReplaced(t: Terminal): Promise<boolean> {
  const pid = await blockPid(t.block);
  return pid !== null && pid !== t.pid;
}

const api = async <T>(session: string, method: string, args: object): Promise<T> =>
  JSON.parse(await rex(["api", "call", "-s", session, method, "-"], JSON.stringify(args))) as T;

// Сессия с меткой label; создаётся, если её нет. Параллельные запуски ждут одну и ту же.
const creating = new Map<string, Promise<string>>();

function sessionFor(label: string): Promise<string> {
  const pending = creating.get(label);
  if (pending) return pending;
  const found = (async () => {
    const { sessions } = JSON.parse(await rex(["ls", "--json"])) as { sessions: { session_id: string; label: string }[] | null };
    const existing = sessions?.find((s) => s.label === label);
    if (existing) return existing.session_id;
    return (await api<{ session_id: string }>("", "session.create", { label })).session_id;
  })().finally(() => creating.delete(label));
  creating.set(label, found);
  return found;
}

interface NewTerminal {
  // Метка сессии, в которой открывается вкладка.
  space: string;
  label: string;
  cwd: string;
  env: Record<string, string>;
  columns: number;
  rows: number;
  command: string[];
}

export async function createTerminal(o: NewTerminal): Promise<Terminal> {
  const session = await sessionFor(o.space);
  const created = await api<{ window_id: string; block_ids: string[] }>(session, "session.new_window", {
    session_id: session, window_label: o.label, focus: false,
    layout: { block: { flavor: "com.superlogical.terminal.shell", label: o.label, options: {
      shell: "none", command: o.command, cwd: o.cwd, env: o.env, size: { columns: o.columns, rows: o.rows },
    } } },
  });
  const t = { session, window: created.window_id, block: created.block_ids[0], pid: 0 };
  const pid = await blockPid(t.block);
  if (pid === null) {
    await closeTerminal(t);
    throw new Error("программа завершилась сразу после запуска");
  }
  return { ...t, pid };
}

// Закрывает вкладку; уже закрытая — не ошибка.
export async function closeTerminal(t: Terminal): Promise<void> {
  try {
    await api(t.session, "session.close_window", { session_id: t.session, window_id: t.window });
  } catch (e) {
    if (!(e instanceof NotFound)) throw e;
  }
}

export const renameTerminal = (t: Terminal, label: string) =>
  api(t.session, "session.set_window_label", { session_id: t.session, window_id: t.window, label });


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

// Свёрнутая вставка в поле ввода claude: «❯ [Pasted text #1 +22 lines]», под ней нижняя рамка поля.
export function pasteWaiting(screen: string): boolean {
  const lines = screen.split("\n");
  const input = lines.findLastIndex((l) => l.startsWith("❯"));
  return input >= 0 && /\[Pasted text #\d+/.test(lines[input]) && lines.slice(input + 1).some((l) => l.startsWith("───"));
}

// Сразу после запуска claude может пропустить Enter, поэтому он повторяется, пока вставка в поле ввода.
export async function submit(block: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await sendKeys(block, ["Enter"]);
    await sleep(1000);
    if (!pasteWaiting(await capture(block, 20))) return;
    console.error(`[paste ${block}] вставка осталась в поле ввода`);
  }
  throw new Error("claude не принял сообщение: оно осталось в поле ввода терминала");
}

// Вставка через bracketed paste: многострочный текст попадает в claude одним сообщением.
export async function paste(block: string, text: string): Promise<void> {
  await insert(block, text);
  await sleep(200);
  await submit(block);
}

export async function insert(block: string, text: string): Promise<void> {
  await rex(["api", "call", "-s", block, "block.event", "-"], JSON.stringify({ block_id: block, event: { type: "paste", payload: { text } } }));
}
