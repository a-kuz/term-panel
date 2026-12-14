import assert from "node:assert/strict";
import test from "node:test";
import { transcriptTitle } from "../src/core/transcript.ts";

test("custom title survives repeated automatic titles, later reads and another rename", () => {
  const ai = JSON.stringify({ type: "ai-title", aiTitle: "Первое сообщение" });
  const named = (customTitle: string) => JSON.stringify({ type: "custom-title", customTitle });
  assert.equal(transcriptTitle([ai]).title, "Первое сообщение");
  const batch = transcriptTitle([ai, named("Доставка"), ai, named("Доставка"), ai]);
  assert.equal(batch.title, "Доставка");
  assert.equal(transcriptTitle([ai], batch.custom).title, "Доставка");
  assert.equal(transcriptTitle([named("Оплата"), ai], batch.custom).title, "Оплата");
});
