// Строка вызова инструмента в цитате хода.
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
