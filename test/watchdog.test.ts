import assert from "node:assert/strict";
import { test } from "node:test";
import { subscribe, type CoreEvent } from "../src/core/events.ts";
import { onAnswer, onApiError, resetWatch, retryPrompt, RETRY_DELAYS } from "../src/core/watchdog.ts";

const lost = { error: "server_error", text: "API Error: Connection lost mid-response. The response above may be incomplete." };

function collect(id: string): CoreEvent[] {
  const got: CoreEvent[] = [];
  subscribe((e) => { if (e.id === id && e.type === "api-error") got.push(e); });
  return got;
}

test("обрыв связи: попытки с растущей паузой, после последней watchdog сдаётся", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const id = "wd_1";
  const got = collect(id);
  for (let i = 0; i <= RETRY_DELAYS.length; i++) onApiError(id, lost);
  assert.deepEqual(got.map((e) => e.type === "api-error" && e.retryIn), [...RETRY_DELAYS, null]);
  resetWatch(id);
});

test("нормальный ответ между обрывами начинает серию заново", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const id = "wd_2";
  const got = collect(id);
  onApiError(id, lost);
  onAnswer(id);
  onApiError(id, lost);
  assert.deepEqual(got.map((e) => e.type === "api-error" && e.retryIn), [RETRY_DELAYS[0], RETRY_DELAYS[0]]);
  resetWatch(id);
});

test("лимит, авторизация и давний обрыв не возобновляются", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const id = "wd_3";
  const got = collect(id);
  onApiError(id, { error: "rate_limit", text: "You've hit your 5-hour limit" });
  onApiError(id, { error: "authentication_failed", text: "Please run /login" });
  onApiError(id, { ...lost, timestamp: new Date(Date.now() - 3600_000).toISOString() });
  assert.equal(got.length, 0);
});

test("в просьбе продолжить — настоящий текст ошибки", () => {
  assert.ok(retryPrompt(lost.text + "\n").includes("«API Error: Connection lost mid-response. The response above may be incomplete.»"));
});
