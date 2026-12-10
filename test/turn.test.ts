import assert from "node:assert/strict";
import { test } from "node:test";
import type { Block } from "../src/core/index.ts";
import { addBlock, consume, finish, LIMIT, newTurn, pack } from "../src/telegram/turn.ts";

const text = (markdown: string): Block => ({ kind: "text", markdown });
let toolSeq = 0;
const tool = (name: string, arg = "", input: Record<string, unknown> = { file_path: arg }): Block => ({ kind: "tool", toolId: `t${++toolSeq}`, name, input });

test("инструменты и текст идут в порядке появления", () => {
  const turn = newTurn();
  for (const b of [tool("Read", "a.ts"), text("первый"), tool("Bash", "", { command: "uname" }), tool("Edit", "b.ts"), text("второй")]) addBlock(turn, b, true);
  finish(turn, true);
  const [m] = pack(turn, { draft: false, open: false });
  const order = ["a.ts", "первый", "uname", "b.ts", "второй"].map((s) => m.html.indexOf(s));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.equal(m.html.match(/<blockquote expandable>/g)?.length, 2);
});

test("черновик только дописывается: каждый кадр продолжает предыдущий", () => {
  const turn = newTurn();
  let prev = "";
  for (const b of [tool("Read", "a"), tool("Grep", "x"), text("ответ"), tool("Bash", "ls"), text("ещё")]) {
    addBlock(turn, b, true);
    const frame = pack(turn, { draft: true, open: true }).at(-1)!.html;
    // Открытая цитата инструментов растёт внутри себя: сравниваем без закрывающего тега.
    assert.ok(frame.startsWith(prev.replace(/<\/blockquote>$/, "")), `${JSON.stringify(prev)} → ${JSON.stringify(frame)}`);
    prev = frame;
  }
});

test("в черновике цитата развёрнута, в сообщении свёрнута, раскладка одинаковая", () => {
  const turn = newTurn();
  addBlock(turn, tool("Bash", "ls"), true);
  addBlock(turn, text("ok"), true);
  const draft = pack(turn, { draft: true, open: true });
  const final = pack(turn, { draft: false, open: true });
  assert.match(draft[0].html, /^<blockquote>/);
  assert.match(final[0].html, /^<blockquote expandable>/);
  assert.deepEqual(draft.map((m) => m.parts), final.map((m) => m.parts));
});

test("длинный ход режется на сообщения не длиннее лимита, отправленное снимается с начала", () => {
  const turn = newTurn();
  for (let i = 0; i < 6; i++) addBlock(turn, text(`абзац ${i} ` + "x".repeat(1500)), true);
  const messages = pack(turn, { draft: false, open: true });
  assert.ok(messages.length > 1);
  for (const m of messages) assert.ok(m.html.length <= LIMIT);
  consume(turn, messages.slice(0, -1));
  const rest = pack(turn, { draft: false, open: true });
  assert.equal(rest.length, 1);
  assert.equal(rest[0].html, messages.at(-1)!.html);
});

test("без verbose и для служебных инструментов строк нет", () => {
  const turn = newTurn();
  addBlock(turn, tool("Bash", "ls"), false);
  addBlock(turn, tool("TodoWrite"), true);
  finish(turn, true);
  assert.equal(pack(turn, { draft: false, open: false }).length, 0);
});

test("в группе открытая цитата ждёт текста", () => {
  const turn = newTurn();
  addBlock(turn, tool("Bash", "ls"), true);
  assert.equal(pack(turn, { draft: false, open: false }).length, 0);
  addBlock(turn, text("готово"), true);
  assert.equal(pack(turn, { draft: false, open: false }).length, 1);
});

test("single: вызовы остаются в одной цитате, текст уходит отдельными кусками", () => {
  const turn = newTurn(true);
  for (const b of [tool("Read", "a.ts"), text("первый"), tool("Bash", "", { command: "uname" }), text("второй")]) addBlock(turn, b, true);
  finish(turn, true);
  assert.equal(turn.parts.length, 2);
  assert.ok(turn.parts.every((p) => p.kind === "text"));
  assert.equal(turn.tools.length, 2);
});

test("single: цитата не растёт за лимит, старые строки отбрасываются", () => {
  const turn = newTurn(true);
  for (let i = 0; i < 80; i++) addBlock(turn, tool("Read", `f${i}-` + "x".repeat(100)), true);
  assert.ok(turn.tools.length < 80);
  assert.equal(turn.parts.length, 0);
});
