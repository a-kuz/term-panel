import path from "node:path";
import { DEFAULT_CWD, WS_DIR } from "../config.ts";
import * as core from "../core/index.ts";
import { panelLink } from "../panel/config.ts";
import { expandHome, isDir, shortHome, sleep } from "../util.ts";
import { code, esc } from "./html.ts";
import { isGeneral } from "./ids.ts";
import { sendAttachList, sendDirPicker, sendResumeList } from "./pickers.ts";
import { sendScreen } from "./screen.ts";
import { announceStart } from "./notices.ts";
import { say } from "./send.ts";
import { changeDir, conv, openTopic, resumeInto } from "./topics.ts";

const HELP = `<b>Claude Code через Telegram</b>
Каждая тема — отдельный claude в tmux. Текст в теме уходит в claude, ответы приходят сюда.

/new — новая тема: папка из ~/ws кнопками, или <code>/new имя [папка]</code>
/attach — подключить уже запущенный claude из tmux
/resume — продолжить прошлый разговор (в теме — по её папке, <code>/resume all</code> — все)
/open [папка] — запустить claude в этой теме
/cd [папка] — сменить папку темы, без аргумента — выбор кнопками (claude перезапустится)
/launch команда — чем запускать (claude, ki, claude --model opus)
/stop · /restart — остановить · перезапустить с тем же разговором
/screen — экран терминала с кнопками
/esc · /enter · /keys C-c — клавиши в терминал
/verbose — показывать ли вызовы инструментов
/status · /term — состояние · ссылка на терминал

Прочие /команды (/clear, /compact, /model, /effort, /context, /cost…) уходят в claude как есть.`;

export const BOT_COMMANDS: [string, string][] = [
  ["new", "Новая тема с claude, выбор папки"],
  ["resume", "Продолжить прошлый разговор"],
  ["attach", "Подключить запущенный claude из tmux"],
  ["open", "Запустить claude в этой теме"],
  ["cd", "Сменить папку темы"],
  ["launch", "Команда запуска: claude, ki…"],
  ["stop", "Остановить claude"],
  ["restart", "Перезапустить с тем же разговором"],
  ["screen", "Экран терминала"],
  ["esc", "Esc — прервать claude"],
  ["enter", "Enter"],
  ["keys", "Клавиши tmux: /keys C-c"],
  ["verbose", "Показывать вызовы инструментов"],
  ["status", "Состояние темы"],
  ["term", "Ссылка на веб-терминал"],
  ["clear", "claude: /clear"],
  ["compact", "claude: /compact"],
  ["model", "claude: /model"],
  ["effort", "claude: /effort"],
  ["context", "claude: /context"],
  ["cost", "claude: /cost"],
  ["help", "Справка"],
];

type Handler = (id: string, args: string) => Promise<unknown>;
type TopicHandler = (id: string, args: string, c: core.Conversation) => Promise<unknown>;

const noDir = (id: string, p: string) => say(id, `⚠️ Папки ${code(p)} нет`);

async function pressKeys(id: string, keys: string[]): Promise<void> {
  await core.pressKeys(id, keys);
  await sleep(700);
  await sendScreen(id);
}

// Команды, которые работают и вне темы.
const ANYWHERE: Record<string, Handler> = {
  start: (id) => say(id, HELP),
  help: (id) => say(id, HELP),
  attach: (id) => sendAttachList(id),

  async new(id, args) {
    if (!args) return sendDirPicker(id, "new");
    let [name, ...rest] = args.split(/\s+/).filter(Boolean);
    let dir = rest.join(" ");
    if (!dir && /^[~/]/.test(name)) {
      dir = name;
      name = path.basename(expandHome(dir));
    } else if (!dir && isDir(path.join(WS_DIR, name))) {
      dir = path.join(WS_DIR, name);
    }
    const cwd = expandHome(dir || (isGeneral(id) ? DEFAULT_CWD : conv(id).cwd));
    if (!isDir(cwd)) return noDir(id, cwd);
    return openTopic(name, cwd, id);
  },

  async resume(id, args) {
    if (!args || args === "all") return sendResumeList(id, args === "all");
    const meta = core.findSession(args);
    if (!meta) return say(id, "⚠️ Разговор не найден");
    return resumeInto(id, meta);
  },

  term(id) {
    const link = panelLink(isGeneral(id) ? "" : core.sessionName(conv(id)));
    return say(id, link ? `<a href="${esc(link)}">Веб-терминал</a>` : "config.json панели не найден");
  },
};

const IN_TOPIC: Record<string, TopicHandler> = {
  async open(id, args, c) {
    if (args) {
      const cwd = expandHome(args);
      if (!isDir(cwd)) return noDir(id, cwd);
      c.cwd = cwd;
    }
    await core.start(id);
    return announceStart(id, `▶️ Запускаю claude в ${code(shortHome(c.cwd))}`);
  },

  async cd(id, args, c) {
    if (!args) return sendDirPicker(id, "cd");
    const cwd = path.resolve(c.cwd, expandHome(args));
    return isDir(cwd) ? changeDir(id, cwd) : noDir(id, cwd);
  },

  async launch(id, args, c) {
    if (!args) return say(id, `Запуск: ${code(c.launch)}`);
    c.launch = args;
    core.save();
    return say(id, `Запуск: ${code(args)}. Применится при следующем старте (/restart).`);
  },

  async stop(id, _args, c) {
    const wasAttached = !!c.attached;
    await core.stop(id);
    return say(id, wasAttached ? "🔌 Тема отвязана, claude в tmux продолжает работать" : "⏹ claude остановлен");
  },

  async restart(id) {
    await core.restart(id);
    return announceStart(id, "🔁 Перезапускаю claude");
  },

  screen: (id) => sendScreen(id),
  esc: (id) => pressKeys(id, ["Escape"]),
  enter: (id) => pressKeys(id, ["Enter"]),
  tab: (id) => pressKeys(id, ["Tab"]),

  async keys(id, args) {
    const keys = args.split(/\s+/).filter(Boolean);
    if (!keys.length) return say(id, "Например: <code>/keys C-c</code>, <code>/keys Down Enter</code>, <code>/keys S-Tab</code>");
    return pressKeys(id, keys);
  },

  async verbose(id, _args, c) {
    c.verbose = !c.verbose;
    core.save();
    return say(id, c.verbose ? "🔧 Вызовы инструментов показываю" : "🔇 Только текст ответов");
  },

  async status(id, _args, c) {
    const alive = await core.isAlive(id);
    return say(id, [
      `Папка: ${code(shortHome(c.cwd))}`,
      `Запуск: ${code(c.launch)}`,
      `tmux: ${code(core.sessionName(c))} ${alive ? "работает" : "нет"}${c.attached ? " (подключена через /attach)" : ""}`,
      `Разговор: ${code(c.claudeSession || "—")}`,
      `Сейчас: ${core.turnState(id).busy ? "отвечает" : "ждёт"}`,
    ].join("\n"));
  },
};

export async function onCommand(id: string, cmd: string, args: string): Promise<void> {
  if (Object.hasOwn(ANYWHERE, cmd)) {
    await ANYWHERE[cmd](id, args);
    return;
  }
  if (isGeneral(id)) {
    await say(id, "Эта команда работает внутри темы. Создать тему: /new");
    return;
  }
  const c = conv(id);
  if (Object.hasOwn(IN_TOPIC, cmd)) {
    await IN_TOPIC[cmd](id, args, c);
    return;
  }
  // Остальное — команда самого claude; меню вроде /model видно только на экране.
  core.send(id, `/${cmd}${args ? " " + args : ""}`);
  setTimeout(() => {
    if (!core.turnState(id).busy) sendScreen(id).catch(() => {});
  }, 2500);
}
