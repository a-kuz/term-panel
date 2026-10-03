// Telegram-бот: каждая тема (форум-группы или лички с ботом) — отдельный Claude Code в tmux.
// Ввод: текст темы вставляется в claude через tmux. Вывод: ответы читаются из jsonl-транскрипта,
// события (старт, конец хода, запрос разрешения) приходят от хуков плагина cc-plugin.
import fs from "node:fs";
import { RUN_DIR, TOKEN, CHAT_ID, ALLOWED } from "./bot/config.js";
import { state } from "./bot/state.js";
import { api } from "./bot/telegram.js";
import { skipOldEvents } from "./bot/events.js";
import { BOT_COMMANDS } from "./bot/commands.js";
import { pollUpdates } from "./bot/updates.js";
import { tick, watchSessions, restoreReady } from "./bot/watch.js";

if (!TOKEN || !CHAT_ID || !ALLOWED.size) {
  console.error("bot.env: нужны BOT_TOKEN, CHAT_ID, ALLOWED_USERS");
  process.exit(1);
}

fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
skipOldEvents();
await restoreReady();
const commands = BOT_COMMANDS.map(([command, description]) => ({ command, description }));
for (const chat_id of [CHAT_ID, ...ALLOWED]) {
  await api("setMyCommands", { commands, scope: { type: "chat", chat_id } }).catch((e) => console.error(`[commands ${chat_id}] ${e.message}`));
}
setInterval(tick, 1000);
setInterval(() => watchSessions().catch((e) => console.error(`[watch] ${e.message}`)), 4500);
console.error(`term-bot: chat ${CHAT_ID}, ${Object.keys(state.topics).length} тем`);
pollUpdates();
