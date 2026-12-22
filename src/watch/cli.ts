// Команда cc-plugin/watch: правила мониторинга чатов из сессии claude.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { RUN_DIR } from "../config.ts";
import { errorMessage } from "../util.ts";
import { CONFIG_PATH, readRules, saveRules, type Chat, type Rule, type Settings } from "./config.ts";

const USAGE = `Мониторинг чатов Telegram от аккаунта пользователя (только чтение): новые сообщения приходят в разговор бота.

watch list
watch add <chat> --label Метка [настройки]     добавить чат или изменить его настройки
watch remove <chat>
watch set [настройки]                          настройки всего правила
watch delete                                   удалить правило

Правило выбирает --rule Имя, без него — правило с именем разговора. --target <chat>_<thread> — куда
доставлять, по умолчанию этот разговор (${process.env.CCBOT_CONV || "не определён"}).
Настройки: --mode all|mentions (все сообщения или только обращения), --own context|wake|skip (свои сообщения
пользователя: вместе с чужими, но сами не будят; как чужие; никак), --quiet 20 --addressed-quiet 5 --cap 120
(секунды: тишина перед пачкой, она же после обращения, предел), --words "клод,claude" (слова-обращения).
<chat> — id, как в list_chats telegram-user: личка и бот — положительный, группа — отрицательный.
Новый чат доставляется с момента добавления. Изменения бот подхватывает за пару секунд.`;

const number = (v: string | undefined, name: string) => {
  if (v === undefined) return undefined;
  if (!/^-?\d+(\.\d+)?$/.test(v)) throw new Error(`${name}: нужно число, а не «${v}»`);
  return Number(v);
};

export function run(argv: string[], self = process.env.CCBOT_CONV, file = CONFIG_PATH): string {
  // Отрицательные id parseArgs принял бы за ключи: значение приклеивается к своему ключу, чат вынимается.
  argv = argv.reduce<string[]>((all, a) => {
    const key = all.at(-1);
    if (/^-\d/.test(a) && key?.startsWith("--") && !key.includes("=")) all[all.length - 1] = `${key}=${a}`;
    else all.push(a);
    return all;
  }, []);
  const at = argv.findIndex((a, i) => i > 0 && /^-?\d+$/.test(a) && (!argv[i - 1].startsWith("--") || argv[i - 1].includes("=")));
  const chatArg = at < 0 ? undefined : argv[at];
  const string = { type: "string" } as const;
  const { values: o, positionals } = parseArgs({
    args: argv.filter((_, i) => i !== at), allowPositionals: true,
    options: {
      rule: string, target: string, label: string, mode: string, own: string, quiet: string, "addressed-quiet": string,
      cap: string, words: string, help: { type: "boolean" },
    },
  });
  const [command, ...rest] = positionals;
  if (o.help || !command) return USAGE;
  if (rest.length) throw new Error(`лишний аргумент «${rest[0]}»`);
  const rules = readRules(file);
  if (command === "list") return rules.length ? JSON.stringify(rules, null, 2) : "правил нет";

  const name = o.rule ?? self;
  if (!name) throw new Error("укажите --rule: эта сессия запущена не ботом");
  let rule = rules.find((r) => r.name === name);
  const settings: Partial<Settings> = Object.fromEntries(Object.entries({
    mode: o.mode, own: o.own, quiet: number(o.quiet, "--quiet"), addressedQuiet: number(o["addressed-quiet"], "--addressed-quiet"),
    cap: number(o.cap, "--cap"), words: o.words?.split(",").map((w) => w.trim()).filter(Boolean),
  }).filter(([, v]) => v !== undefined));
  const chat = () => {
    if (chatArg === undefined) throw new Error("укажите id чата");
    return Number(chatArg);
  };
  const existing = (): Rule => {
    if (!rule) throw new Error(`правила «${name}» нет`);
    return rule;
  };
  if (command !== "add" && command !== "remove" && chatArg !== undefined) throw new Error(`${command} не принимает чат`);

  let done: string;
  if (command === "add") {
    const id = chat();
    if (!rule) {
      const target = o.target ?? self;
      if (!target) throw new Error("укажите --target: эта сессия запущена не ботом");
      rules.push(rule = { name, target, chats: [] });
    } else if (o.target) rule.target = o.target;
    const found = rule.chats.find((c) => c.chat === id);
    if (!found && !o.label) throw new Error("укажите --label");
    if (found) Object.assign(found, settings, o.label ? { label: o.label } : {});
    else rule.chats.push({ chat: id, label: o.label!, ...settings } satisfies Chat);
    done = `ok: чат ${id} в правиле «${name}» → ${rule.target}`;
  } else if (command === "remove") {
    const id = chat();
    if (!existing().chats.some((c) => c.chat === id)) throw new Error(`чата ${id} в правиле «${name}» нет`);
    rule!.chats = rule!.chats.filter((c) => c.chat !== id);
    done = `ok: чат ${id} убран из правила «${name}»`;
  } else if (command === "set") {
    Object.assign(existing(), settings, o.target ? { target: o.target } : {});
    done = `ok: правило «${name}» изменено`;
  } else if (command === "delete") {
    rules.splice(rules.indexOf(existing()), 1);
    done = `ok: правило «${name}» удалено`;
  } else throw new Error(`неизвестная команда «${command}»`);
  saveRules(rules, file);
  return done;
}

// Доставка ждёт, пока у цели нет разговора: опечатка в --target иначе незаметна.
function targetWarning(): string {
  const state = path.join(RUN_DIR, "bot-state.json");
  if (!fs.existsSync(state)) return "";
  const { conversations } = JSON.parse(fs.readFileSync(state, "utf8"));
  const missing = readRules().filter((r) => !conversations[r.target]).map((r) => r.target);
  return missing.length ? `\nвнимание: у бота нет разговора ${missing.join(", ")}, сообщения будут ждать его` : "";
}

if (import.meta.main) {
  try {
    console.log(run(process.argv.slice(2)) + targetWarning());
  } catch (e) {
    console.error(`watch: ${errorMessage(e)}`);
    process.exitCode = 1;
  }
}
