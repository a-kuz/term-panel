// Ответы claude из jsonl-транскрипта: текст и вызовы инструментов появляются там целыми блоками.
import { fileSize, readLines } from "../util.ts";
import { conversation, save } from "./store.ts";
import { emit } from "./events.ts";

interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface TranscriptRecord {
  type?: string;
  isSidechain?: boolean;
  message?: { content?: unknown };
}

const SUMMARY_FIELDS = ["command", "file_path", "notebook_path", "pattern", "url", "query", "description", "skill"];

// Главный аргумент вызова одной строкой: команда, путь, запрос.
export function toolSummary(input: Record<string, unknown> = {}): string {
  const field = SUMMARY_FIELDS.find((f) => input[f] !== undefined && input[f] !== null);
  return field ? String(input[field]).split("\n")[0] : "";
}

export function readTranscript(id: string): void {
  const c = conversation(id);
  if (!c?.transcript) return;
  const size = fileSize(c.transcript);
  if (size === null) return;
  if (c.pos === undefined || c.pos > size) c.pos = size;
  const { lines, pos } = readLines(c.transcript, c.pos);
  if (pos === c.pos) return;
  c.pos = pos;
  save();
  for (const line of lines) {
    let rec: TranscriptRecord;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type !== "assistant" || rec.isSidechain || !Array.isArray(rec.message?.content)) continue;
    for (const b of rec.message.content as ContentBlock[]) {
      if (b.type === "text" && b.text?.trim()) emit({ type: "block", id, block: { kind: "text", markdown: b.text } });
      else if (b.type === "tool_use" && b.name) emit({ type: "block", id, block: { kind: "tool", name: b.name, summary: toolSummary(b.input) } });
    }
  }
}
