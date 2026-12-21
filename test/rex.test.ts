import assert from "node:assert/strict";
import { test } from "node:test";
import { guideLink } from "../src/guide.ts";
import { pasteWaiting, rexKey } from "../src/rex.ts";

test("клавиши /keys переводятся в запись rex", () => {
  const cases: Record<string, string> = {
    "C-c": "ctrl+c", "S-Tab": "shift+tab", BTab: "shift+tab", "M-b": "alt+b", "C-S-Left": "ctrl+shift+left",
    Enter: "enter", Escape: "escape", Up: "up", BSpace: "backspace", PPage: "page_up", NPage: "page_down", F5: "f5",
  };
  for (const [key, expected] of Object.entries(cases)) assert.equal(rexKey(key), expected, key);
});

test("цифры, буквы и слова уходят текстом", () => {
  for (const key of ["1", "y", "G", "привет", "-", "C-"]) assert.equal(rexKey(key), null, key);
});

test("название сессии в ссылке — после #", () => {
  const url = new URL(guideLink("Слоты & «час» #1"));
  assert.equal(url.pathname, "/rex");
  assert.equal(decodeURIComponent(url.hash.slice(1)), "Слоты & «час» #1");
  assert.equal(new URL(guideLink("")).hash, "");
});

const box = (input: string) => `──────────── Первое окно ─\n❯ ${input}\n────────────────────────\n\n  paste again to expand`;

test("вставка, оставшаяся в поле ввода, видна на экране", () => {
  assert.equal(pasteWaiting(box("[Pasted text #1 +22 lines]")), true);
  assert.equal(pasteWaiting(box("")), false);
  assert.equal(pasteWaiting(`❯ [Pasted text #1 +22 lines]\n\n✽ Pontificating…\n${box("")}`), false);
  assert.equal(pasteWaiting("обычная оболочка $"), false);
});
