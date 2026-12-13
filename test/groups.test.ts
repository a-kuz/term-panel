import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { allowedChat, getProfile, readGroups, validChatId } from "../src/groups.ts";
import { makeId, tmuxName } from "../src/telegram/ids.ts";

test("у тем с одинаковым номером в разных группах разные терминалы", () => {
  const a = makeId(-1000000000011, 123);
  const b = makeId(-1000000000022, 123);
  assert.notEqual(tmuxName(a), tmuxName(b));
  assert.notEqual(tmuxName(a), tmuxName(makeId(123, 123)));
});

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
  for (const data of [[row, row], [{ ...row, profile: "sh -c whoami" }], [{...row, chatId: 1}], {}]) {
    fs.writeFileSync(f, JSON.stringify(data));
    assert.throws(() => readGroups(f));
  }
});
