// Ход claude из jsonl-транскрипта: текст, вызовы инструментов и их результаты появляются там целыми блоками.
import { fileSize, readLines } from "../util.ts";
import { conversation, save } from "./store.ts";
import { emit, type Block, type ToolImage } from "./events.ts";
import { onAnswer, onApiError } from "./watchdog.ts";

interface ContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface TranscriptRecord {
  type?: string;
  // Сообщение другой сессии (SendMessage): kind "peer", имя отправителя и текст.
  origin?: { kind?: string; name?: string; body?: string };
  isSidechain?: boolean;
  message?: { content?: unknown };
  aiTitle?: string;
  customTitle?: string;
  timestamp?: string;
  // Запись Claude Code об ошибке API вместо ответа.
  isApiErrorMessage?: boolean;
  error?: string;
}

// Результат инструмента бывает огромным (Read, Bash): каналу хватает начала.
const RESULT_LIMIT = 64 * 1024;

function resultText(content: unknown): string {
  const text = typeof content === "string"
    ? content
    : Array.isArray(content) ? content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n") : "";
  return text.slice(0, RESULT_LIMIT);
}

function resultImages(content: unknown): ToolImage[] {
  if (!Array.isArray(content)) return [];
  const out: ToolImage[] = [];
  for (const c of content) {
    const src = c?.type === "image" ? c.source : null;
    if (src?.type === "base64" && typeof src.data === "string" && typeof src.media_type === "string") out.push({ mediaType: src.media_type, data: src.data });
  }
  return out;
}

function toBlock(rec: TranscriptRecord, b: ContentBlock): Block | null {
  if (rec.type === "assistant") {
    if (b.type === "text" && b.text?.trim()) return { kind: "text", markdown: b.text };
    if (b.type === "tool_use" && b.name && b.id) return { kind: "tool", toolId: b.id, name: b.name, input: b.input ?? {} };
  }
  if (rec.type === "user" && b.type === "tool_result" && b.tool_use_id) {
    return { kind: "tool-result", toolId: b.tool_use_id, isError: b.is_error === true, text: resultText(b.content), images: resultImages(b.content) };
  }
  return null;
}

export function transcriptTitle(lines: string[], previousCustom?: string): { custom?: string; title?: string } {
  let custom = previousCustom;
  let ai: string | undefined;
  for (const line of lines) {
    if (!line.includes('"custom-title"') && !line.includes('"ai-title"')) continue;
    let rec: TranscriptRecord;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.isSidechain) continue;
    if (rec.type === "custom-title" && rec.customTitle) custom = rec.customTitle;
    if (rec.type === "ai-title" && rec.aiTitle) ai = rec.aiTitle;
  }
  return { custom, title: custom || ai };
}

export function readTranscript(id: string): void {
  const c = conversation(id);
  if (!c?.transcript) return;
  const size = fileSize(c.transcript);
  if (size === null) return;
  if (c.pos === undefined || c.pos > size) c.pos = size;
  const { lines, pos } = readLines(c.transcript, c.pos);
  const initialize = c.titleTranscript !== c.transcript;
  if (pos === c.pos && !(initialize && c.running)) return;
  const titles = initialize
    ? transcriptTitle(readLines(c.transcript, 0).lines)
    : transcriptTitle(lines, c.customTitle);
  c.titleTranscript = c.transcript;
  c.customTitle = titles.custom;
  if (titles.title && titles.title !== c.title) {
    c.title = titles.title;
    emit({ type: "title", id, title: titles.title });
  }
  c.pos = pos;
  save();
  for (const line of lines) {
    let rec: TranscriptRecord;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.isSidechain) continue;
    if (rec.type === "user" && rec.origin?.kind === "peer" && rec.origin.body) {
      emit({ type: "peer", id, from: rec.origin.name || "сессия claude", body: rec.origin.body });
      continue;
    }
    if (!Array.isArray(rec.message?.content)) continue;
    if (rec.type === "assistant") {
      if (rec.isApiErrorMessage) {
        const text = (rec.message.content as ContentBlock[]).map((b) => b.text ?? "").join("\n");
        onApiError(id, { error: rec.error, text, timestamp: rec.timestamp });
      } else onAnswer(id);
    }
    for (const b of rec.message.content as ContentBlock[]) {
      const block = toBlock(rec, b);
      if (block) emit({ type: "block", id, block });
    }
  }
}
