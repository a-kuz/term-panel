// Правила мониторинга в run/watch.json: набор чатов → разговор бота. Файл правят cc-plugin/watch и человек.
import fs from "node:fs";
import path from "node:path";
import { RUN_DIR } from "../config.ts";
import { expandHome } from "../util.ts";

export const CONFIG_PATH = path.join(RUN_DIR, "watch.json");

// Задаются у правила, у отдельного чата перекрываются. Паузы в секундах.
export interface Settings {
  // all — все сообщения, mentions — только обращения.
  mode: "all" | "mentions";
  // Свои сообщения пользователя: context — вместе с чужими, но сами разговор не будят; wake — как чужие; skip — никак.
  own: "context" | "wake" | "skip";
  // Тишина перед отправкой пачки, она же после обращения и предел от первого сообщения.
  quiet: number;
  addressedQuiet: number;
  cap: number;
  // Обращение — любое из слов без учёта регистра; упоминание пользователя и ответ ему — обращение всегда.
  words: string[];
}

export const DEFAULTS: Settings = {
  mode: "all", own: "context", quiet: 20, addressedQuiet: 5, cap: 120, words: ["клод", "claude"],
};

export interface Chat extends Partial<Settings> {
  chat: number;
  label: string;
  // user (по умолчанию) — аккаунт пользователя, bot-log — журнал слушателя другого бота.
  source?: "user" | "bot-log";
  // Для bot-log: журнал и скрипт слушателя, который его пишет.
  log?: string;
  listener?: string;
}

export interface Rule extends Partial<Settings> {
  name: string;
  // id разговора: <chat>_<thread>.
  target: string;
  chats: Chat[];
}

export interface Entry extends Settings {
  key: string;
  chat: number;
  label: string;
  target: string;
  source: "user" | "bot-log";
  log: string;
  listener?: string;
}

const SETTING_CHECKS: Record<keyof Settings, (v: unknown) => boolean> = {
  mode: (v) => v === "all" || v === "mentions",
  own: (v) => v === "context" || v === "wake" || v === "skip",
  quiet: seconds,
  addressedQuiet: seconds,
  cap: seconds,
  words: (v) => Array.isArray(v) && v.every(text),
};

function seconds(v: unknown): boolean {
  return typeof v === "number" && v >= 0 && v <= 86_400;
}

function text(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

function check(where: string, value: Record<string, unknown>, fields: Record<string, (v: unknown) => boolean>): void {
  for (const [name, v] of Object.entries(value)) {
    const ok = fields[name] ?? SETTING_CHECKS[name as keyof Settings];
    if (!ok) throw new Error(`${where}: неизвестное поле ${name}`);
    if (!ok(v)) throw new Error(`${where}: неверное значение ${name}: ${JSON.stringify(v)}`);
  }
}

const required = (where: string, value: Record<string, unknown>, names: string[]) => {
  for (const name of names) if (value[name] === undefined) throw new Error(`${where}: нет поля ${name}`);
};

export function validateRules(value: unknown): Rule[] {
  const rules = (value as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) throw new Error("нужен объект {\"rules\": [...]}");
  const names = new Set<string>();
  for (const r of rules) {
    const where = `правило ${JSON.stringify(r?.name)}`;
    if (!r || typeof r !== "object") throw new Error("правило — не объект");
    check(where, r, { name: text, target: (v) => typeof v === "string" && /^-?\d+_\d+$/.test(v), chats: Array.isArray });
    required(where, r, ["name", "target", "chats"]);
    if (names.has(r.name)) throw new Error(`${where} повторяется`);
    names.add(r.name);
    const chats = new Set<number>();
    for (const c of r.chats) {
      const at = `${where}, чат ${c?.chat}`;
      if (!c || typeof c !== "object") throw new Error(`${where}: чат — не объект`);
      check(at, c, {
        chat: (v) => Number.isSafeInteger(v) && v !== 0, label: text, log: text, listener: text,
        source: (v) => v === "user" || v === "bot-log",
      });
      required(at, c, c.source === "bot-log" ? ["chat", "label", "log"] : ["chat", "label"]);
      if (chats.has(c.chat)) throw new Error(`${at} повторяется`);
      chats.add(c.chat);
      if (String(c.chat) === r.target.split("_")[0]) throw new Error(`${at}: правило доставляет в этот же чат`);
    }
  }
  return rules;
}

export function readRules(file = CONFIG_PATH): Rule[] {
  return fs.existsSync(file) ? validateRules(JSON.parse(fs.readFileSync(file, "utf8"))) : [];
}

export function saveRules(rules: Rule[], file = CONFIG_PATH): void {
  validateRules({ rules });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ rules }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const settingsOf = (from: Partial<Settings>): Partial<Settings> =>
  Object.fromEntries(Object.keys(DEFAULTS).filter((k) => k in from).map((k) => [k, from[k as keyof Settings]]));

export const entriesOf = (rules: Rule[]): Entry[] =>
  rules.flatMap((r) => r.chats.map((c) => ({
    ...DEFAULTS, ...settingsOf(r), ...settingsOf(c),
    key: `${r.name}|${c.chat}|${c.source ?? "user"}`, chat: c.chat, label: c.label, target: r.target,
    source: c.source ?? "user", log: expandHome(c.log), listener: c.listener && expandHome(c.listener),
  })));
