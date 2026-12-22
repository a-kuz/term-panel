// Бот: каждый разговор канала — отдельный Claude Code в терминале rex. Ввод вставляется в claude через rex,
// ответы читаются из jsonl-транскрипта, события (старт, конец хода, запрос разрешения) приходят от хуков cc-plugin.
import * as core from "./core/index.ts";
import { startWatch } from "./watch/index.ts";
import { pollUpdates, startCoordinators, startTelegram } from "./telegram/index.ts";

await startTelegram();
await core.restoreReady();
core.startCore();
await startCoordinators().catch((e) => console.error(`[coordinator] ${e}`));
startWatch();
console.error(`term-bot: ${Object.keys(core.conversations).length} разговоров`);
await pollUpdates();
