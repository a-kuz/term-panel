import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function expandHome(p: string | null | undefined): string {
  if (!p || p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function shortHome(p: string): string {
  const home = os.homedir();
  if (p === home) return "~";
  return p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
}

export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function fileSize(file: string): number | null {
  try {
    return fs.statSync(file).size;
  } catch {
    return null;
  }
}

export function readSlice(file: string, start: number, length: number): string {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

// Целые строки, дописанные в файл после позиции from; недописанная последняя строка остаётся до следующего чтения.
export function readLines(file: string, from: number): { lines: string[]; pos: number } {
  const size = fileSize(file) ?? 0;
  if (size <= from) return { lines: [], pos: from };
  const text = readSlice(file, from, size - from);
  const end = text.lastIndexOf("\n");
  if (end < 0) return { lines: [], pos: from };
  return { lines: text.slice(0, end).split("\n"), pos: from + Buffer.byteLength(text.slice(0, end + 1)) };
}
