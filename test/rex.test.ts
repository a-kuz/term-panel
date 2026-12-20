import assert from "node:assert/strict";
import { test } from "node:test";
import { guideLink } from "../src/guide.ts";
import { rexKey } from "../src/rex.ts";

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
