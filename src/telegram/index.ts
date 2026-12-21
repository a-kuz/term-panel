// Канал Telegram: тема форум-группы или лички с ботом — отдельный разговор с claude.
import { groupFor, launchName, readGroups } from "../groups.ts";
import { telegram } from "../config.ts";
import * as core from "../core/index.ts";
import { errorMessage, shortHome, sleep } from "../util.ts";
import { api } from "./api.ts";
import { BOT_COMMANDS } from "./commands.ts";
import { code, esc } from "./html.ts";
import { isPrivate, isTelegramId, parseId } from "./ids.ts";
import { activeStreams, discardStream, flush, onBlock, onTurnStart, sendBlockImages, sendBlockPdf } from "./output.ts";
import { announceReady, announceStart } from "./notices.ts";
import { questionClosed, showQuestion } from "./questions.ts";
import { useChatNames } from "./telegram-tools.ts";
import { sendScreen } from "./screen.ts";
import { say, sendFiles, terminalButton, typing } from "./send.ts";
import { openTopicFor, remindCoordinator, renameTopic, reviveCoordinator, startCoordinators } from "./topics.ts";

export { pollUpdates } from "./updates.ts";
export { startCoordinators } from "./topics.ts";

// Сообщения темы уходят по одному, в порядке событий.
const chains = new Map<string, Promise<void>>();

function serial(id: string, task: () => Promise<unknown>): void {
  const next = (chains.get(id) ?? Promise.resolve())
    .then(task)
    .then(() => {}, (e) => console.error(`[telegram ${id}] ${errorMessage(e)}`));
  chains.set(id, next);
  next.finally(() => {
    if (chains.get(id) === next) chains.delete(id);
  });
}

const flushNow = (id: string) => serial(id, () => flush(id, !core.turnState(id).busy));

function onEvent(e: core.CoreEvent): void {
  if (!isTelegramId(e.id)) return;
  const { id } = e;
  if (!isPrivate(id) && !groupFor(parseId(id).chat)?.enabled) {
    discardStream(id);
    if (e.type === "files") core.filesSent(e.requestId, "Группа отключена");
    if (e.type === "new-topic") core.topicOpened(e.requestId, "Группа отключена");
    return;
  }
  const name = () => launchName(core.conversation(id)?.launch ?? "");
  switch (e.type) {
    case "ready":
      serial(id, () => announceReady(id, `✅ ${name()} готов · ${code(shortHome(e.cwd))} · ${code(e.sessionId)}`, e.sessionId));
      break;
    case "not-started":
      serial(id, () => sendScreen(id, `${name()} ещё не запустился`));
      break;
    case "autostart":
      serial(id, () => announceStart(id, `▶️ Запускаю ${name()} в ${code(shortHome(e.cwd))}`));
      break;
    case "turn-start":
      onTurnStart(id);
      if (!isPrivate(id)) void typing(id);
      flushNow(id);
      break;
    case "block":
      onBlock(id, e.block);
      flushNow(id);
      if (e.block.kind === "tool-result") {
        serial(id, () => sendBlockImages(id, e.block));
        serial(id, () => sendBlockPdf(id, e.block));
      }
      break;
    case "turn-end":
      serial(id, () => flush(id, true));
      break;
    case "title":
      serial(id, () => renameTopic(id, e.title).catch((err) => console.error(`[title ${id}] ${errorMessage(err)}`)));
      break;
    case "attention":
      serial(id, async () => {
        await sleep(400);
        await flush(id, true, false);
        await sendScreen(id, e.message || `${name()} ждёт ответа`, true);
      });
      break;
    case "question":
      serial(id, async () => {
        await flush(id, true, false);
        await showQuestion(id, e.requestId, e.questions);
      });
      break;
    case "files":
      serial(id, async () => {
        let result;
        try {
          result = await sendFiles(id, e.files);
        } catch (err) {
          result = `ошибка: ${errorMessage(err)}`;
        }
        core.filesSent(e.requestId, result);
      });
      break;
    case "new-topic":
      serial(id, async () => {
        let result;
        try {
          result = await openTopicFor(id, e.title, e.task);
        } catch (err) {
          result = `ошибка: ${errorMessage(err)}`;
        }
        core.topicOpened(e.requestId, result);
      });
      break;
    case "peer":
      serial(id, () => say(id, `✉️ <b>${esc(e.from)}</b>\n<blockquote expandable>${esc(e.body.slice(0, 3500))}</blockquote>`));
      break;
    case "question-closed":
      serial(id, () => questionClosed(e.requestId));
      break;
    case "exited":
      serial(id, async () => {
        await flush(id, true, false);
        if (!e.attached && await reviveCoordinator(id)) return;
        await say(id, e.attached
          ? "⏹ Подключённый claude завершился. Напиши что-нибудь — продолжу этот разговор в новой сессии."
          : `⏹ ${name()} завершился. Напиши что-нибудь — продолжу этот разговор.`);
      });
      break;
    case "restarted":
      remindCoordinator(id);
      break;
    case "api-error":
      serial(id, () => say(id, e.retryIn === null
        ? `⚠️ Связь с API обрывается ${e.attempt} раз подряд, сам больше не возобновляю. Напиши что-нибудь, чтобы продолжить.`
        : `🔁 Обрыв связи с API. Через ${Math.round(e.retryIn / 1000)} с напишу «продолжай» (попытка ${e.attempt}).`));
      break;
    case "error":
      serial(id, () => say(id, `⚠️ ${esc(e.message)}`));
      break;
  }
}

// Черновики обновляются и без новых блоков: в них строка статуса claude.
function tickDrafts(): void {
  for (const id of activeStreams()) {
    if (!isPrivate(id) && !groupFor(parseId(id).chat)?.enabled) discardStream(id);
    else if (!chains.has(id)) flushNow(id);
  }
}

// В группе черновиков нет, ход виден по «печатает…»; Telegram гасит его через 5 секунд.
function tickTyping(): void {
  const enabled = new Set(readGroups().filter(g => g.enabled).map(g => g.chatId));
  for (const [id, c] of Object.entries(core.conversations)) {
    if (!c.running || !isTelegramId(id) || isPrivate(id) || !enabled.has(parseId(id).chat)) continue;
    const { busy, since } = core.turnState(id);
    if (busy && Date.now() - since < 30 * 60_000) void typing(id);
  }
}

export async function startTelegram(): Promise<void> {
  if (!telegram.token || !telegram.allowed.size) {
    throw new Error("bot.env: нужны BOT_TOKEN и ALLOWED_USERS");
  }
  useChatNames(core.channelState("telegram-names", {}), core.save);
  core.subscribe(onEvent);
  setInterval(tickDrafts, 1000);
  setInterval(tickTyping, 4500);
  const configured = new Set<number>();
  const updateCommands = () => {
    const groups = readGroups().filter(g => g.enabled).map(g => g.chatId);
    for (const chat_id of [...telegram.allowed, ...groups]) {
      if (configured.has(chat_id)) continue;
      configured.add(chat_id);
      const commands = BOT_COMMANDS.map(([command, description]) => ({ command, description }));
      void api("setMyCommands", { commands, scope: { type: "chat", chat_id } }).catch(e => {
        configured.delete(chat_id);
        console.error(`[commands ${chat_id}] ${errorMessage(e)}`);
      });
    }
  };
  const syncGroups = () => {
    updateCommands();
    startCoordinators().catch((e) => console.error(`[coordinator] ${errorMessage(e)}`));
  };
  updateCommands();
  setInterval(syncGroups, 60_000);
}
