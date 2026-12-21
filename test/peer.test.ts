import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createConversation, deleteConversation } from "../src/core/store.ts";
import { subscribe, type CoreEvent } from "../src/core/events.ts";
import { readTranscript } from "../src/core/transcript.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "peer-test-"));

test("сообщение другой сессии из транскрипта — событие peer с отправителем", () => {
  const dir = tmp();
  const file = path.join(dir, "t.jsonl");
  fs.writeFileSync(file, "");
  const id = "peer-test_1";
  createConversation(id, { cwd: dir, launch: "claude", verbose: true, running: true, transcript: file, pos: 0, titleTranscript: file });
  const events: CoreEvent[] = [];
  const off = subscribe((e) => events.push(e));
  try {
    const peer = { type: "user", origin: { kind: "peer", from: "uds:/tmp/cc-socks/1.sock", name: "Координатор dostavka", body: "Сделай «воронку»\nи напиши мне" }, message: { role: "user", content: "<cross-session-message>…</cross-session-message>" } };
    const human = { type: "user", origin: { kind: "human" }, message: { role: "user", content: "обычный ввод" } };
    const side = { ...peer, isSidechain: true };
    fs.appendFileSync(file, [peer, human, side].map((r) => JSON.stringify(r)).join("\n") + "\n");
    readTranscript(id);
    const peers = events.filter((e) => e.type === "peer");
    assert.deepEqual(peers, [{ type: "peer", id, from: "Координатор dostavka", body: "Сделай «воронку»\nи напиши мне" }]);
  } finally {
    off();
    deleteConversation(id);
    fs.rmSync(dir, { recursive: true });
  }
});

test("new-topic передаёт название и задачу боту целиком и печатает его ответ", async () => {
  const dir = tmp();
  const hooks = path.join(dir, "hooks.log");
  const answers = path.join(dir, "answers");
  fs.mkdirSync(answers);
  const title = `Тема с "кавычками" и \\ слэшем`;
  const task = "Первая строка\n\tвторая с табом и 'апострофом'\n$HOME не раскрывается\n";
  const child = spawn(path.resolve("cc-plugin/new-topic"), [title], { env: { ...process.env, CCBOT_CONV: "-100_0", CCBOT_HOOKS: hooks, CCBOT_ANSWERS: answers } });
  child.stdin.end(task);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const started = Date.now();
  while (!fs.existsSync(hooks) || !fs.readFileSync(hooks, "utf8").includes("\n")) {
    assert.ok(Date.now() - started < 3000, "new-topic не записал событие");
    await new Promise((r) => setTimeout(r, 20));
  }
  const [conv, json] = fs.readFileSync(hooks, "utf8").trimEnd().split("\t");
  const ev = JSON.parse(json);
  assert.equal(conv, "-100_0");
  assert.deepEqual({ ...ev, request_id: "x" }, { hook_event_name: "NewTopic", request_id: "x", title, task });
  fs.writeFileSync(path.join(answers, `topic-${ev.request_id}.txt`), "ok: открыта тема 77");
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 0);
  assert.equal(out.trim(), "ok: открыта тема 77");
  assert.equal(fs.readdirSync(answers).length, 0, "ответ забран");
  fs.rmSync(dir, { recursive: true });
});

test("new-topic вне бота отказывает", async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CCBOT_")));
  const child = spawn(path.resolve("cc-plugin/new-topic"), ["x"], { env });
  child.stdin.end("задача");
  assert.equal(await new Promise((r) => child.on("close", r)), 1);
});
