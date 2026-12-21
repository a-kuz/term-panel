// Перезапуск сервера rex для разговора: блок остался, процесс в нём другой. Ядро должно само поднять разговор.
// Сервер не перезапускается: в записанном терминале подменяется pid. Запускает настоящий claude в /tmp.
import assert from "node:assert/strict";
import * as core from "../src/core/index.ts";
import { sleep } from "../src/util.ts";

const id = `restart-e2e_${process.pid}`;
const seen: string[] = [];
const texts: string[] = [];
core.subscribe((e) => { if (e.id === id && e.type === "block" && e.block.kind === "text") texts.push(e.block.markdown); });
core.subscribe((e) => { if (e.id === id) { seen.push(e.type); console.log(`  событие ${e.type}`); } });
const until = async (what: string, ok: () => boolean, ms: number) => {
  const t0 = Date.now();
  while (!ok()) { if (Date.now() - t0 > ms) throw new Error(`не дождался: ${what}; события: ${seen.join(", ")}`); await sleep(100); }
  console.log(`✓ ${what} (${Date.now() - t0} мс)`);
};
core.createConversation(id, { cwd: "/tmp", launch: "claude", verbose: true, running: false, space: `restart-e2e-${process.pid}`, title: "Проверка перезапуска" });
core.startCore();
try {
  await core.start(id);
  await until("claude готов", () => seen.includes("ready"), 20000);
  core.send(id, "Запомни слово «арбуз». Ответь одним словом: готово");
  await until("первый ответ", () => texts.some((t) => /готово/i.test(t)) && seen.includes("turn-end"), 60000);
  const before = core.conversation(id)!.terminal!;
  core.conversation(id)!.terminal = { ...before, pid: before.pid + 100000 };
  seen.length = 0;
  await until("ядро само продолжило разговор", () => seen.includes("restarted"), 8000);
  assert.ok(!seen.includes("exited"), "перезапуск сервера не считается завершением");
  await until("новый claude готов", () => seen.includes("ready"), 20000);
  const after = core.conversation(id)!.terminal!;
  console.log(`  было окно ${before.window.slice(-6)}, стало ${after.window.slice(-6)}`);
  assert.notEqual(after.window, before.window, "новая вкладка");
  assert.equal(await core.isAlive(id), true);
  texts.length = 0;
  core.send(id, "Какое слово я просил запомнить? Одним словом.");
  await until("продолженный разговор помнит слово", () => texts.some((t) => /арбуз/i.test(t)), 60000);
  console.log("✓ старая вкладка закрыта, новая жива");
} catch (e) {
  console.error(`✗ ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  const c = core.conversation(id);
  if (c?.terminal) await core.stop(id);
  const { execFileSync } = await import("node:child_process");
  const { REX_BIN } = await import("../src/config.ts");
  for (const sid of JSON.parse(execFileSync(REX_BIN, ["ls", "--json"], { encoding: "utf8" })).sessions.filter((x: { label: string }) => x.label === `restart-e2e-${process.pid}`).map((x: { session_id: string }) => x.session_id)) execFileSync(REX_BIN, ["kill", sid]);
  core.deleteConversation(id);
  await sleep(400);
  process.exit(process.exitCode);
}
