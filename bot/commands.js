import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CWD, WS_DIR, esc, expandHome, shortHome, panelLink, sleep } from "./config.js";
import { topic, rt, saveState, sessionName, isGeneral } from "./state.js";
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
const noDir = (key, p) => say(key, `⚠️ Папки <code>${esc(p)}</code> нет`);

function inTopic(key) {
  if (!isGeneral(key)) return true;
  say(key, "Эта команда работает внутри темы. Создать тему: /new");
  return false;
}

// Команды без темы (в General) не требуют существующей сессии.
const GLOBAL = {
  start: (key) => say(key, HELP),
  help: (key) => say(key, HELP),
  attach: (key) => sendAttachList(key),

  async new(key, args) {
    if (!args) return sendDirPicker(key, "new");
    let [name, ...rest] = args.split(/\s+/).filter(Boolean);
    let dir = rest.join(" ");
    if (!dir && /^[~/]/.test(name)) { dir = name; name = path.basename(expandHome(dir)); }
    else if (!dir && isDir(path.join(WS_DIR, name))) dir = path.join(WS_DIR, name);
    const cwd = expandHome(dir || (isGeneral(key) ? DEFAULT_CWD : topic(key).cwd));
    if (!isDir(cwd)) return noDir(key, cwd);
    return openTopic(name, cwd, key);
  },

  async resume(key, args) {
    if (!args || args === "all") return sendResumeList(key, args === "all");
    const meta = findSession(args);
    if (!meta) return say(key, "⚠️ Разговор не найден");
    return resumeInto(key, meta);
  },

  term(key) {
    const link = panelLink(isGeneral(key) ? "" : sessionName(key));
    return say(key, link ? `<a href="${esc(link)}">Веб-терминал</a>` : "config.json панели не найден");
  },
};

const IN_TOPIC = {
  async open(key, args, t) {
    if (args) {
      const cwd = expandHome(args);
      if (!isDir(cwd)) return noDir(key, cwd);
      t.cwd = cwd;
    }
    await startSession(key);
    return say(key, `▶️ Запускаю claude в <code>${esc(shortHome(t.cwd))}</code>`);
  },

  cd(key, args, t) {
    if (!args) return sendDirPicker(key, "cd");
    const cwd = path.resolve(t.cwd, expandHome(args));
    return isDir(cwd) ? changeDir(key, cwd) : noDir(key, cwd);
  },

  launch(key, args, t) {
    if (!args) return say(key, `Запуск: <code>${esc(t.launch)}</code>`);
    t.launch = args;
    saveState();
    return say(key, `Запуск: <code>${esc(args)}</code>. Применится при следующем старте (/restart).`);
  },

  async stop(key, args, t) {
    const wasAttached = t.attached;
    await stopSession(key);
    return say(key, wasAttached ? "🔌 Тема отвязана, claude в tmux продолжает работать" : "⏹ claude остановлен");
  },

  async restart(key, args, t) {
    await startSession(key, t.claudeSession && t.transcript ? { resume: t.claudeSession } : {});
    return say(key, "🔁 Перезапускаю claude");
  },

  screen: (key) => sendScreen(key),
  esc: (key) => pressKeys(key, ["Escape"]),
  enter: (key) => pressKeys(key, ["Enter"]),
  tab: (key) => pressKeys(key, ["Tab"]),
  keys(key, args) {
    const keys = args.split(/\s+/).filter(Boolean);
    if (!keys.length) return say(key, "Например: <code>/keys C-c</code>, <code>/keys Down Enter</code>, <code>/keys S-Tab</code>");
    return pressKeys(key, keys);
  },

  verbose(key, args, t) {
    t.verbose = !t.verbose;
    saveState();
    return say(key, t.verbose ? "🔧 Вызовы инструментов показываю" : "🔇 Только текст ответов");
  },

  async status(key, args, t) {
    const alive = await hasSession(sessionName(key));
    return say(key, [
      `Папка: <code>${esc(shortHome(t.cwd))}</code>`,
      `Запуск: <code>${esc(t.launch)}</code>`,
      `tmux: <code>${esc(sessionName(key))}</code> ${alive ? "работает" : "нет"}${t.attached ? " (подключена через /attach)" : ""}`,
      `Разговор: <code>${esc(t.claudeSession || "—")}</code>`,
      `Сейчас: ${rt(key).busy ? "отвечает" : "ждёт"}`,
    ].join("\n"));
  },
};

async function pressKeys(key, keys) {
  await sendKeys(key, keys);
  await sleep(700);
  return sendScreen(key);
}

export async function onCommand(key, cmd, args) {
  if (GLOBAL[cmd]) return GLOBAL[cmd](key, args);
  if (!inTopic(key)) return;
  if (IN_TOPIC[cmd]) return IN_TOPIC[cmd](key, args, topic(key));
  // Остальное — команда самого claude; меню вроде /model видно только на экране.
  queueInput(key, `/${cmd}${args ? " " + args : ""}`);
  setTimeout(() => { if (!rt(key).busy) sendScreen(key).catch(() => {}); }, 2500);
}
