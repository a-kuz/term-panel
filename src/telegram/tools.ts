// Строка вызова инструмента в цитате хода и его подробности спойлером.
import path from "node:path";
import { clip } from "../util.ts";
import { code, esc } from "./html.ts";

const SUMMARY_FIELDS = ["command", "file_path", "notebook_path", "pattern", "url", "query", "description", "skill"];

const firstLine = (v: unknown) => String(v).split("\n")[0];

export function toolLine(name: string, input: Record<string, unknown>): string {
  // У Bash есть описание команды человеческими словами; сама команда длинная и переносится на несколько строк.
  if (name === "Bash") {
    const what = typeof input.description === "string" && input.description.trim()
      ? esc(clip(input.description.trim(), 80))
      : code(clip(firstLine(input.command ?? ""), 80));
    return `💻 ${what}`;
  }
  const field = SUMMARY_FIELDS.find((f) => input[f] !== undefined && input[f] !== null);
  const arg = field ? firstLine(input[field]) : "";
  return `🔧 <b>${esc(name)}</b>${arg ? " " + code(clip(arg, 120)) : ""}`;
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic"]);

// Путь к картинке, которую читает Read, иначе null.
export function imagePath(name: string, input: Record<string, unknown>): string | null {
  const p = name === "Read" && typeof input.file_path === "string" ? input.file_path : null;
  return p && IMAGE_EXT.has(path.extname(p).toLowerCase()) ? p : null;
}

// Путь к PDF, который читает Read, иначе null.
export function pdfPath(name: string, input: Record<string, unknown>): string | null {
  const p = name === "Read" && typeof input.file_path === "string" ? input.file_path : null;
  return p && path.extname(p).toLowerCase() === ".pdf" ? p : null;
}

// Что передано инструменту: команда Bash как есть, у остальных — поля ввода.
function inputText(name: string, input: Record<string, unknown>): string {
  if (name === "Bash" && typeof input.command === "string") return `$ ${input.command}`;
  if (name === "Edit") return `${input.file_path}\n--- было\n${input.old_string}\n+++ стало\n${input.new_string}`;
  if (name === "Write") return `${input.file_path}\n${input.content}`;
  return Object.entries(input).filter(([k]) => k !== "description").map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
}

const cut = (text: string, max: number) => {
  text = text.trimEnd();
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const rest = text.slice(max).split("\n").length;
  return `${head}\n… ещё ${rest} строк`;
};

// Подробности вызова под спойлером: ввод и результат, результат режется до budget символов.
export function toolDetail(name: string, input: Record<string, unknown>, result: { isError: boolean; text: string } | null, budget: number): string {
  const parts = [cut(inputText(name, input), Math.max(400, Math.floor(budget / 2)))];
  if (result) parts.push((result.isError ? "⚠️ " : "") + cut(result.text || "(пусто)", budget));
  return `<tg-spoiler><code>${esc(parts.join("\n\n"))}</code></tg-spoiler>`;
}
