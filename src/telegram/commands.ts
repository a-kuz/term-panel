import path from "node:path";
import { boundDir, cwdForChat, getProfile, launchForChat, launchName } from "../groups.ts";
import { WS_DIR } from "../config.ts";
import * as core from "../core/index.ts";
import { panelLink } from "../panel/config.ts";
import { errorMessage, expandHome, isDir, shortHome, sleep } from "../util.ts";
import { code, esc } from "./html.ts";
import { isCoordinator, isGeneral, isTelegramId, makeId, parseId } from "./ids.ts";
import { sendAttachList, sendDirPicker, sendResumeList } from "./pickers.ts";
import { sendScreen } from "./screen.ts";
import { announceStart } from "./notices.ts";
import { say, typing } from "./send.ts";
import { changeDir, conv, openTopic, resumeInto } from "./topics.ts";

const HELP = `<b>ИИ через Telegram</b>
Каждая тема — отдельный разговор в tmux. Модель для новых тем выбирается в админке.

/new — новая тема: папка из ~/ws кнопками, или <code>/new имя [папка]</code>. В группе с папкой: <code>/new Название темы</code>, со второй строки — задача
/attach — подключить уже запущенный claude из tmux
/resume — продолжить прошлый разговор (в теме — по её папке, <code>/resume all</code> — все)
/open [папка] — начать новый разговор в этой теме
/cd [папка] — сменить папку темы, без аргумента — выбор кнопками (новый разговор)
/launch профиль — запуск темы (au, ki, ki2, codex, claude). /launch default вернёт профиль группы
/stop · /restart — остановить · перезапустить с тем же разговором
/rename — агент назовёт тему по текущему разговору
/screen — экран терминала с кнопками
/esc · /enter · /keys C-c — клавиши в терминал
/verbose — показывать ли вызовы инструментов
/status · /term — состояние (в General — все темы) · ссылка на терминал
/usage — лимиты подписки Claude, работает и в General

Codex поддерживает /clear и продолжение по /restart. Команды Claude Code (/compact, /model, /effort, /context…) уходят в Claude, «_» в имени становится «-»: /add_dir → /add-dir.`;

export const BOT_COMMANDS: [string, string][] = [
  ["new", "Новая тема, выбор папки"],
  ["resume", "Продолжить прошлый разговор"],
  ["attach", "Подключить запущенный claude из tmux"],
  ["open", "Начать новый разговор в теме"],
  ["cd", "Сменить папку темы"],
  ["launch", "Профиль или команда запуска"],
  ["stop", "Остановить сессию"],
  ["restart", "Перезапустить с тем же разговором"],
  ["screen", "Экран терминала"],
  ["esc", "Esc — прервать ответ"],
  ["enter", "Enter"],
  ["keys", "Клавиши tmux: /keys C-c"],
  ["verbose", "Показывать вызовы инструментов"],
  ["tab", "Tab"],
  ["status", "Состояние темы, в General — все темы"],
  ["usage", "Лимиты подписки Claude"],
  ["term", "Ссылка на веб-терминал"],
  ["clear", "Новый разговор"],
  ["compact", "claude: сжать контекст"],
  ["context", "claude: что занимает контекст"],
  ["model", "claude: сменить модель"],
  ["effort", "claude: уровень усилий"],
  ["fast", "claude: быстрый режим"],
  ["plan", "claude: режим плана"],
  ["rewind", "claude: откатить код или разговор"],
  ["btw", "claude: вопрос, не прерывая работу"],
  ["tasks", "claude: фоновые задачи"],
  ["code_review", "claude: ревью текущего diff"],
  ["security_review", "claude: ревью безопасности"],
  ["simplify", "claude: упростить изменённый код"],
  ["init", "claude: создать CLAUDE.md"],
  ["memory", "claude: CLAUDE.md и память"],
  ["add_dir", "claude: добавить рабочую папку"],
  ["export", "claude: экспорт разговора"],
  ["rename", "Назвать тему по текущему разговору"],
  ["mcp", "claude: MCP-серверы"],
  ["permissions", "claude: правила разрешений"],
  ["skills", "claude: список скиллов"],
  ["hooks", "claude: хуки"],
  ["doctor", "claude: проверка установки"],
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

const percentBar = (p: number) => "▓".repeat(Math.round(p / 10)) + "░".repeat(10 - Math.round(p / 10));

const resetTime = (d: Date) => {
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString("ru-RU", sameDay ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

async function usage(id: string): Promise<unknown> {
  void typing(id);
  let u: core.Usage;
  try {
    u = await core.planUsage();
  } catch (e) {
    return say(id, `⚠️ Лимиты не получил: ${esc(errorMessage(e))}`);
  }
  const rows = ([["5 часов", u.fiveHour], ["Неделя", u.sevenDay], ["Неделя Opus", u.sevenDayOpus], ["Неделя Sonnet", u.sevenDaySonnet]] as const)
    .filter(([, w]) => w)
    .map(([name, w]) => `<b>${name}</b>: <code>${percentBar(w!.percent)}</code> ${Math.round(w!.percent)}%${w!.resetsAt ? ` · сброс ${resetTime(w!.resetsAt)}` : ""}`);
  return say(id, rows.length ? `📊 Лимиты Claude\n${rows.join("\n")}` : "Лимитов в ответе нет");
}

// Сводка по темам чата: папка и состояние claude.
function overview(id: string): Promise<unknown> {
  const { chat } = parseId(id);
  const link = (cid: string, text: string) =>
    chat < 0 ? `<a href="https://t.me/c/${String(chat).replace(/^-100/, "")}/${parseId(cid).thread}">${esc(text)}</a>` : esc(text);
  const rows = Object.entries(core.conversations)
    .filter(([cid, c]) => c.running && isTelegramId(cid) && parseId(cid).chat === chat && !isGeneral(cid))
    .map(([cid, c]) => ({ cid, c, busy: core.turnState(cid).busy }))
    .sort((a, b) => Number(b.busy) - Number(a.busy))
    .map(({ cid, c, busy }) => `${busy ? "⏳ отвечает" : "💤 ждёт"} · ${link(cid, c.title || shortHome(c.cwd))} · ${code(shortHome(c.cwd))}`);
  const boss = isCoordinator(id) ? core.conversation(makeId(chat, 0)) : undefined;
  const header = `Модель новых тем: ${code(launchName(launchForChat(chat)))}`
    + (boss ? `\n🧭 Координатор: ${!boss.running ? "остановлен" : core.turnState(id).busy ? "отвечает" : "ждёт"} · ${code(shortHome(boss.cwd))}` : "");
  return say(id, header + "\n" + (rows.length ? `Запущено: ${rows.length}\n${rows.join("\n")}` : "Активных тем нет. Новая тема: /new"));
}

// Аргументы /new: «имя [папка]», со второй строки — задача. У группы с папкой первая строка целиком
// название, папкой считается только последнее слово с «~» или «/» в начале.
export function parseNew(args: string, bound: boolean): { title: string; dir: string; task: string } {
  const [first, ...lines] = args.split("\n");
  const head = first.trim();
  const m = bound ? head.match(/^(.*\S)\s+([~/]\S*)$/) : head.match(/^(\S+)\s+(.+)$/);
  return { title: m?.[1] ?? head, dir: m?.[2] ?? "", task: lines.join("\n").trim() };
}

// Команды, которые работают и вне темы.
const ANYWHERE: Record<string, Handler> = {
  usage: (id) => usage(id),
  start: (id) => say(id, HELP),
  help: (id) => say(id, HELP),
  attach: (id) => sendAttachList(id),

  async new(id, args) {
    const bound = boundDir(parseId(id).chat);
    if (!args) return bound ? openTopic(path.basename(bound), bound, id) : sendDirPicker(id, "new");
    const { title, dir: explicitDir, task } = parseNew(args, !!bound);
    let name = title;
    let dir = explicitDir;
    if (!dir && /^[~/]/.test(name)) {
      dir = name;
      name = path.basename(expandHome(dir));
    } else if (!dir && isDir(path.join(WS_DIR, name))) {
      dir = path.join(WS_DIR, name);
    }
    const cwd = expandHome(dir || (isGeneral(id) ? cwdForChat(parseId(id).chat) : conv(id).cwd));
    if (!isDir(cwd)) return noDir(id, cwd);
    return openTopic(name, cwd, id, task);
  },

  async resume(id, args) {
    const launch = isGeneral(id) ? launchForChat(parseId(id).chat) : conv(id).launch;
    if (launch === "codex") return say(id, "Чтобы продолжить Codex, напишите в прежней теме или используйте /restart.");
    if (!args || args === "all") return sendResumeList(id, args === "all");
    const meta = core.findSession(args);
    if (!meta) return say(id, "⚠️ Разговор не найден");
    return resumeInto(id, meta);
  },

  term(id) {
    const link = panelLink(isGeneral(id) && !isCoordinator(id) ? "" : core.sessionName(conv(id)));
    return say(id, link ? `<a href="${esc(link)}">Веб-терминал</a>` : "config.json панели не найден");
  },
};

const IN_TOPIC: Record<string, TopicHandler> = {
  async rename(id, args) {
    core.send(id, args ? `/rename ${args}` : "/rename");
  },

  async open(id, args, c) {
    if (args) {
      const cwd = expandHome(args);
      if (!isDir(cwd)) return noDir(id, cwd);
      c.cwd = cwd;
    }
    if (!c.customLaunch) c.launch = launchForChat(parseId(id).chat);
    await core.start(id);
    return announceStart(id, `▶️ Запускаю ${launchName(c.launch)} в ${code(shortHome(c.cwd))}`);
  },

  async cd(id, args, c) {
    if (!args) return sendDirPicker(id, "cd");
    const cwd = path.resolve(c.cwd, expandHome(args));
    return isDir(cwd) ? changeDir(id, cwd) : noDir(id, cwd);
  },

  async launch(id, args, c) {
    if (!args) return say(id, `Запуск: ${code(c.launch)}`);
    if (args === "k2") args = "ki2";
    c.customLaunch = args !== "default";
    c.launch = c.customLaunch ? (getProfile(args)?.launch ?? args) : launchForChat(parseId(id).chat);
    core.save();
    return say(id, `Запуск: ${code(c.launch)}. Применится при следующем старте (/restart).`);
  },

  async stop(id, _args, c) {
    const wasAttached = !!c.attached;
    await core.stop(id);
    return say(id, wasAttached ? "🔌 Тема отвязана, claude в tmux продолжает работать" : `⏹ ${launchName(c.launch)} остановлен`);
  },

  async restart(id, _args, c) {
    await core.restart(id);
    return announceStart(id, `🔁 Перезапускаю ${launchName(c.launch)}`);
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
  if (isGeneral(id) && cmd === "status") {
    await overview(id);
    return;
  }
  if (isGeneral(id) && !isCoordinator(id)) {
    await say(id, "Эта команда работает внутри темы. Создать тему: /new");
    return;
  }
  const c = conv(id);
  if (Object.hasOwn(IN_TOPIC, cmd)) {
    await IN_TOPIC[cmd](id, args, c);
    return;
  }
  if ((c.running ? c.activeLaunch ?? c.launch : c.launch) === "codex" && !c.attached) {
    if (cmd === "clear") core.send(id, "/clear");
    else await say(id, "В этой теме работает Codex. Доступны /clear, /restart, /stop и /status.");
    return;
  }
  // Остальное — команда самого claude; меню вроде /model видно только на экране.
  core.send(id, `/${cmd.replaceAll("_", "-")}${args ? " " + args : ""}`);
  setTimeout(() => {
    if (!core.turnState(id).busy) sendScreen(id).catch(() => {});
  }, 2500);
}
