// Бот: каждый разговор канала — отдельный Claude Code в tmux. Ввод вставляется в claude через tmux,
// ответы читаются из jsonl-транскрипта, события (старт, конец хода, запрос разрешения) приходят от хуков cc-plugin.
import * as core from "./core/index.ts";
import { pollUpdates, startTelegram } from "./telegram/index.ts";

await startTelegram();
await core.restoreReady();
core.startCore();
console.error(`term-bot: ${Object.keys(core.conversations).length} разговоров`);
await pollUpdates();
