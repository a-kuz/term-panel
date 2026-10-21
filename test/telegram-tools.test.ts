import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block } from "../src/core/index.ts";
import { useChatNames } from "../src/telegram/telegram-tools.ts";
import { addBlock, finish, newTurn, pack } from "../src/telegram/turn.ts";

const names: Record<string, string> = {};
useChatNames(names, () => {});

const mcp = (tool: string) => `mcp__telegram-user__${tool}`;
const ok = (result: unknown) => JSON.stringify({ result: typeof result === "string" ? result : JSON.stringify(result) });

function render(calls: [string, Record<string, unknown>, string, boolean?][], verbose = true): string {
  const turn = newTurn();
  calls.forEach(([tool, input, result, isError = false], i) => {
    const blocks: Block[] = [
      { kind: "tool", toolId: `c${i}`, name: mcp(tool), input },
      { kind: "tool-result", toolId: `c${i}`, isError, text: result, images: [] },
    ];
    for (const b of blocks) addBlock(turn, b, verbose);
  });
  finish(turn, verbose);
  return pack(turn, { draft: false, open: false }).map((m) => m.html).join("\n\n");
}

test("отправка — отдельный блок с адресатом, ссылкой на чат и текстом", () => {
  const html = render([["send_message", { chat_id: "-1003763885934", message: "привет <всем>" }, ok("Message sent successfully.")]]);
  assert.match(html, /^✉️ → <a href="https:\/\/t\.me\/c\/3763885934"><b>-1003763885934<\/b><\/a>/);
  assert.match(html, /<blockquote expandable>привет &lt;всем&gt;<\/blockquote>/);
  assert.doesNotMatch(html, /Не ушло/);
});

test("имя чата берётся из list_chats, чтение — строкой с числом сообщений", () => {
  const html = render([
    ["list_chats", { limit: 10 }, ok({ results: [{ chat_id: -1001234, title: "Рабочий чат" }] })],
    ["get_history", { chat_id: -1001234, limit: 20 }, ok({ results: [{ id: 1 }, { id: 2 }] })],
  ]);
  assert.match(html, /💬 Чаты: 1/);
  assert.match(html, /📥 <a href="https:\/\/t\.me\/c\/1234"><b>Рабочий чат<\/b><\/a>: 2 сообщ\./);
});

test("собеседник лички узнаётся по входящим сообщениям", () => {
  render([["get_history", { chat_id: 555, limit: 2 }, ok({ results: [{ id: 1, sender: "Евгений", sender_id: 555 }] })]]);
  assert.equal(names["555"], "Евгений");
});

test("ошибка отправки видна, а без verbose чтение скрыто, отправка — нет", () => {
  const html = render([
    ["get_history", { chat_id: "durov", limit: 5 }, ok({ results: [] })],
    ["reply_to_message", { chat_id: "durov", message_id: 7, text: "ок" }, "FloodWait 30s", true],
  ], false);
  assert.doesNotMatch(html, /📥/);
  assert.match(html, /↩️ → <a href="https:\/\/t\.me\/durov"><b>@durov<\/b><\/a>, ответ на <a href="https:\/\/t\.me\/durov\/7">#7<\/a>/);
  assert.match(html, /⚠️ <i>Не ушло: FloodWait 30s<\/i>/);
});

test("Bash показывается описанием, без описания — первой строкой команды", () => {
  const turn = newTurn();
  addBlock(turn, { kind: "tool", toolId: "b1", name: "Bash", input: { command: "cd x && python3 - <<'EOF'\nprint(1)\nEOF", description: "Считает строки" } }, true);
  addBlock(turn, { kind: "tool", toolId: "b2", name: "Bash", input: { command: "ls -la\nmore" } }, true);
  finish(turn, true);
  const html = pack(turn, { draft: false, open: false })[0].html;
  assert.match(html, /💻 Считает строки\n<tg-spoiler><code>\$ cd x[\s\S]*<\/code><\/tg-spoiler>\n💻 <code>ls -la<\/code>/);
});

test("команда и результат целиком под спойлером, длинный результат режется", () => {
  const turn = newTurn();
  addBlock(turn, { kind: "tool", toolId: "b1", name: "Bash", input: { command: "ls", description: "Список" } }, true);
  addBlock(turn, { kind: "tool-result", toolId: "b1", isError: false, text: "a\nb", images: [] }, true);
  addBlock(turn, { kind: "tool", toolId: "b2", name: "Bash", input: { command: "cat big" } }, true);
  addBlock(turn, { kind: "tool-result", toolId: "b2", isError: true, text: Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n"), images: [] }, true);
  finish(turn, true);
  const messages = pack(turn, { draft: false, open: false });
  assert.match(messages[0].html, /💻 Список\n<tg-spoiler><code>\$ ls\n\na\nb<\/code><\/tg-spoiler>/);
  const all = messages.map((m) => m.html).join("\n\n");
  assert.match(all, /⚠️ line 0\n[\s\S]*… ещё \d+ строк<\/code><\/tg-spoiler>/);
  for (const m of messages) assert.ok(m.html.length <= 3900, `сообщение ${m.html.length} символов`);
});

test("результаты, не влезающие в одну цитату, уходят отдельными сообщениями", () => {
  const turn = newTurn();
  for (let i = 0; i < 6; i++) {
    addBlock(turn, { kind: "tool", toolId: `t${i}`, name: "Bash", input: { command: `cmd ${i}` } }, true);
    addBlock(turn, { kind: "tool-result", toolId: `t${i}`, isError: false, text: "x".repeat(1400), images: [] }, true);
  }
  finish(turn, true);
  const messages = pack(turn, { draft: false, open: false });
  assert.ok(messages.length >= 3);
  for (const m of messages) assert.ok(m.html.length <= 3900, `сообщение ${m.html.length} символов`);
  assert.equal(messages.map((m) => m.html).join("").match(/<tg-spoiler>/g)?.length, 6);
});

test("ошибка telegram-mcp приходит текстом без is_error и всё равно видна", () => {
  const html = render([["send_message", { chat_id: "me", message: "x" }, ok("Invalid chat_id: 'me'. Must be a valid integer ID, or a username string.")]]);
  assert.match(html, /⚠️ <i>Не ушло: Invalid chat_id: 'me'/);
});

test("чтение с текстовым ответом показывает этот текст вместо числа", () => {
  const html = render([["search_messages", { chat_id: "durov", query: "x" }, ok("No messages found matching the criteria.")]]);
  assert.match(html, /📥 .+: \? сообщ\. по «x» — <i>No messages found matching the criteria\.<\/i>/);
});
