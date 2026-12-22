import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { allowedChat, getProfile, groupAllows, profiles, readGroups, saveGroups, validChatId } from "../src/groups.ts";
import { changeGroup, chatRef } from "../src/panel/groups.ts";
import { codexArgs } from "../src/core/codex.ts";
import { parseNew } from "../src/telegram/commands.ts";
import { attachmentPrompt } from "../src/telegram/updates.ts";

test("нет доступа по одному только id группы", () => {
  assert.equal(allowedChat({ id: -1000000000011, type: "supergroup" }), false);
  assert.equal(allowedChat({ id: -1000000000011, type: "supergroup" }, 0), false);
  for (const bad of [0, 1, NaN, 0.1, -1.5, "-100123", -1e25]) assert.equal(validChatId(bad), false);
});

test("группы читаются с диска при смене привязки и принимают только известные профили", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "term-groups-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, "groups.json");
  const row = { chatId: -1000000000011, title: "Test", profile: "au", enabled: true };
  fs.writeFileSync(f, JSON.stringify([row]));
  assert.equal(getProfile(readGroups(f)[0].profile)?.launch, "au");
  fs.writeFileSync(f, JSON.stringify([{ ...row, profile: "ki2" }]));
  assert.equal(getProfile(readGroups(f)[0].profile)?.launch, "ki2");
  for (const data of [[row, row], [{ ...row, profile: "sh -c whoami" }], [{...row, chatId: 1}], [{ ...row, users: ["1"] }], {}]) {
    fs.writeFileSync(f, JSON.stringify(data));
    assert.throws(() => readGroups(f));
  }
});


test("users открывает доступ только в своей включённой группе", () => {
  const group = { chatId: -101, title: "A", profile: "au", enabled: true, users: [987654321] };
  assert.equal(groupAllows(group, 987654321), true);
  assert.equal(groupAllows(group, 987654322), false);
  assert.equal(groupAllows({ ...group, enabled: false }, 987654321), false);
  assert.equal(groupAllows({ ...group, chatId: -102, users: undefined }, 987654321), false);
  assert.equal(groupAllows(undefined, 987654321), false);
  assert.equal(allowedChat({ id: 987654321, type: "private" }, 987654321), false);
});

test("адреса Telegram разбираются без потери цифр", () => {
  assert.equal(chatRef("https://t.me/c/1234567890/3/8?single"), -1001234567890);
  assert.equal(chatRef(" -1001234567890 "), -1001234567890);
  assert.equal(chatRef("https://t.me/example_group/22"), "@example_group");
  assert.equal(chatRef("@example_group"), "@example_group");
  for (const ref of ["", "21888", "https://t.me/+token", "https://other.invalid/c/321/42", "-9.1"]) {
    assert.throws(() => chatRef(ref));
  }
});

test("привязка, смена профиля, пауза, проверка прав и отключение сохраняются независимо", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-groups-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "groups.json");
  const original = { chatId: -101, title: "First", profile: "default", enabled: true };
  saveGroups([original], file);
  const target = { action: "save", chatId: -102, profile: "au", enabled: true };
  const lookup = async (id: string) => ({ chatId: Number(id), title: "Second", forum: false });
  await changeGroup(target, file, lookup);
  assert.equal(readGroups(file)[1].forum, false);
  for (const p of profiles) {
    await changeGroup({ ...target, profile: p.id }, file, lookup);
    assert.deepEqual(readGroups(file)[0], original);
    assert.equal(readGroups(file)[1].profile, p.id);
  }
  await assert.rejects(changeGroup({ ...target, profile: "sh -c whoami" }, file, lookup));
  await changeGroup({ ...target, enabled: false }, file, lookup);
  await assert.rejects(changeGroup(target, file, async () => { throw new Error("нет прав"); }));
  assert.equal(readGroups(file)[1].enabled, false);
  await changeGroup(target, file, lookup);
  const bound = { ...original, forum: true, cwd: "~/ws/x", coordinator: true };
  saveGroups([bound, readGroups(file)[1]], file);
  await changeGroup({ action: "save", chatId: -101, profile: "au", enabled: true }, file, lookup);
  assert.deepEqual(readGroups(file)[0], { ...bound, profile: "au" });
  saveGroups([original, readGroups(file)[1]], file);
  await changeGroup({ action: "remove", chatId: -102 }, file, lookup);
  assert.deepEqual(readGroups(file), [original]);
});

test("Codex получает сообщение через stdin и продолжает свой thread", () => {
  assert.deepEqual(codexArgs(null).slice(-1), ["-"]);
  assert.deepEqual(codexArgs("thread-id").slice(-3), ["resume", "thread-id", "-"]);
  assert.ok(codexArgs(null).includes("--json"));
  assert.ok(!codexArgs(null).includes("--plugin-dir"));
});

test("фото Warlock получает запрет Read, обычные файлы и другие профили остаются как есть", () => {
  const s = attachmentPrompt("что тут?", "/a.jpg", true, "au");
  assert.ok(s.includes("что тут?") && s.includes("Не вызывай Read") && s.includes("ki2"));
  assert.ok(attachmentPrompt("", "/a.JPEG", false, "au").includes("ki2"));
  assert.equal(attachmentPrompt("", "/a.jpg", true, "ki2"), "/a.jpg");
  assert.equal(attachmentPrompt("проверь", "/a.ts", false, "au"), "проверь\n\n/a.ts");
  assert.equal(attachmentPrompt("тест", null, false, "au"), "тест");
});

test("/new: в группе с папкой первая строка — название, остальное — задача", () => {
  assert.deepEqual(parseNew("Купон на первый заказ\nСделай\n\n/v1 не трогай", true),
    { title: "Купон на первый заказ", dir: "", task: "Сделай\n\n/v1 не трогай" });
  assert.deepEqual(parseNew("Правка панели ~/ws/term-panel", true), { title: "Правка панели", dir: "~/ws/term-panel", task: "" });
  assert.deepEqual(parseNew("имя my dir", false), { title: "имя", dir: "my dir", task: "" });
  assert.deepEqual(parseNew("~/ws/x", true), { title: "~/ws/x", dir: "", task: "" });
});
