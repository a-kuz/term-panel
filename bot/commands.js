import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CWD, WS_DIR, esc, expandHome, shortHome, panelLink, sleep } from "./config.js";
import { topic, rt, saveState, sessionName } from "./state.js";
import { say } from "./telegram.js";
import { hasSession, sendKeys } from "./tmux.js";
import { startSession, stopSession, queueInput } from "./sessions.js";
import { sendScreen } from "./screen.js";
import { findSession } from "./history.js";
import { openTopic, changeDir, resumeInto } from "./topics.js";
import { sendDirPicker, sendResumeList, sendAttachList } from "./pickers.js";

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

export const BOT_COMMANDS = [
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

const isDir = (p) => fs.existsSync(p) && fs.statSync(p).isDirectory();
const noDir = (thread, p) => say(thread, `⚠️ Папки <code>${esc(p)}</code> нет`);

function needThread(thread) {
  if (thread) return true;
  say(null, "Эта команда работает внутри темы. Создать тему: /new");
  return false;
}

// Команды без темы (в General) не требуют существующей сессии.
const GLOBAL = {
  start: (thread) => say(thread, HELP),
  help: (thread) => say(thread, HELP),
  attach: (thread) => sendAttachList(thread),

  async new(thread, args) {
    if (!args) return sendDirPicker(thread, "new");
    let [name, ...rest] = args.split(/\s+/).filter(Boolean);
    let dir = rest.join(" ");
    if (!dir && /^[~/]/.test(name)) { dir = name; name = path.basename(expandHome(dir)); }
    else if (!dir && isDir(path.join(WS_DIR, name))) dir = path.join(WS_DIR, name);
    const cwd = expandHome(dir || (thread ? topic(thread).cwd : DEFAULT_CWD));
    if (!isDir(cwd)) return noDir(thread, cwd);
    return openTopic(name, cwd, thread);
  },

  async resume(thread, args) {
    if (!args || args === "all") return sendResumeList(thread, args === "all");
    const meta = findSession(args);
    if (!meta) return say(thread, "⚠️ Разговор не найден");
    return resumeInto(thread, meta);
  },

  term(thread) {
    const link = panelLink(thread ? sessionName(thread) : "");
    return say(thread, link ? `<a href="${esc(link)}">Веб-терминал</a>` : "config.json панели не найден");
  },
};

const IN_TOPIC = {
  async open(thread, args, t) {
    if (args) {
      const cwd = expandHome(args);
      if (!isDir(cwd)) return noDir(thread, cwd);
      t.cwd = cwd;
    }
    await startSession(thread);
    return say(thread, `▶️ Запускаю claude в <code>${esc(shortHome(t.cwd))}</code>`);
  },

  cd(thread, args, t) {
    if (!args) return sendDirPicker(thread, "cd");
    const cwd = path.resolve(t.cwd, expandHome(args));
    return isDir(cwd) ? changeDir(thread, cwd) : noDir(thread, cwd);
  },

  launch(thread, args, t) {
    if (!args) return say(thread, `Запуск: <code>${esc(t.launch)}</code>`);
    t.launch = args;
    saveState();
    return say(thread, `Запуск: <code>${esc(args)}</code>. Применится при следующем старте (/restart).`);
  },

  async stop(thread, args, t) {
    const wasAttached = t.attached;
    await stopSession(thread);
    return say(thread, wasAttached ? "🔌 Тема отвязана, claude в tmux продолжает работать" : "⏹ claude остановлен");
  },

  async restart(thread, args, t) {
    await startSession(thread, t.claudeSession && t.transcript ? { resume: t.claudeSession } : {});
    return say(thread, "🔁 Перезапускаю claude");
  },

  screen: (thread) => sendScreen(thread),
  esc: (thread) => pressKeys(thread, ["Escape"]),
  enter: (thread) => pressKeys(thread, ["Enter"]),
  tab: (thread) => pressKeys(thread, ["Tab"]),
  keys(thread, args) {
    const keys = args.split(/\s+/).filter(Boolean);
    if (!keys.length) return say(thread, "Например: <code>/keys C-c</code>, <code>/keys Down Enter</code>, <code>/keys S-Tab</code>");
    return pressKeys(thread, keys);
  },

  verbose(thread, args, t) {
    t.verbose = !t.verbose;
    saveState();
    return say(thread, t.verbose ? "🔧 Вызовы инструментов показываю" : "🔇 Только текст ответов");
  },

  async status(thread, args, t) {
    const alive = await hasSession(sessionName(thread));
    return say(thread, [
      `Папка: <code>${esc(shortHome(t.cwd))}</code>`,
      `Запуск: <code>${esc(t.launch)}</code>`,
      `tmux: <code>${esc(sessionName(thread))}</code> ${alive ? "работает" : "нет"}${t.attached ? " (подключена через /attach)" : ""}`,
      `Разговор: <code>${esc(t.claudeSession || "—")}</code>`,
      `Сейчас: ${rt(thread).busySince ? "отвечает" : "ждёт"}`,
    ].join("\n"));
  },
};

async function pressKeys(thread, keys) {
  await sendKeys(thread, keys);
  await sleep(700);
  return sendScreen(thread);
}

export async function onCommand(thread, cmd, args) {
  if (GLOBAL[cmd]) return GLOBAL[cmd](thread, args);
  if (!needThread(thread)) return;
  if (IN_TOPIC[cmd]) return IN_TOPIC[cmd](thread, args, topic(thread));
  // Остальное — команда самого claude; меню вроде /model видно только на экране.
  queueInput(thread, `/${cmd}${args ? " " + args : ""}`);
  setTimeout(() => { if (!rt(thread).busySince) sendScreen(thread).catch(() => {}); }, 2500);
}
