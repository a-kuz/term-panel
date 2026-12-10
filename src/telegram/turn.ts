// Ход claude в HTML-кусках в порядке появления: текст ответа по абзацам, подряд идущие вызовы
// инструментов — одной цитатой. Куски только дописываются в конец: показанное не меняется.
import type { Block } from "../core/index.ts";
import { chunkMd, mdToHtml } from "./html.ts";
import { isTelegramTool, renderTelegramTool, type Rendered, type ToolResult } from "./telegram-tools.ts";
import { toolDetail, toolLine } from "./tools.ts";

// Запас до лимита Telegram в 4096 символов.
export const LIMIT = 3900;

const SILENT_TOOLS = new Set(["AskUserQuestion", "TodoWrite", "TaskCreate", "TaskUpdate", "ToolSearch"]);

// Строка цитаты инструментов; у вызова claude есть toolId, по нему подставляются подробности результата.
interface ToolLine {
  html: string;
  toolId?: string;
  name?: string;
  input?: Record<string, unknown>;
}

type Part = { kind: "text"; html: string } | { kind: "tools"; lines: ToolLine[] };

// Сколько символов результата показывать под спойлером.
const DETAIL_BUDGET = 1500;

export interface Turn {
  // Готовые куски, ещё не отправленные сообщениями.
  parts: Part[];
  // Строки открытой цитаты инструментов: она дописывается, пока не придёт текст.
  tools: ToolLine[];
  // Вызовы telegram-user, ждущие результата: показываются по нему.
  waiting: Map<string, { name: string; input: Record<string, unknown> }>;
  // Все вызовы остаются в одной цитате (её показывают правкой одного сообщения), в parts попадает только текст.
  // Не влезающие в сообщение старые строки отбрасываются.
  single: boolean;
}

export const newTurn = (single = false): Turn => ({ parts: [], tools: [], waiting: new Map(), single });

// В черновике цитата развёрнута, чтобы были видны новые вызовы; в сообщении — свёрнута.
const quote = (lines: ToolLine[], draft: boolean) =>
  `<blockquote${draft ? "" : " expandable"}>${lines.map((l) => l.html).join("\n")}</blockquote>`;

const render = (part: Part, draft: boolean) => (part.kind === "text" ? part.html : quote(part.lines, draft));

function closeTools(turn: Turn): void {
  if (turn.single) return;
  if (turn.tools.length) turn.parts.push({ kind: "tools", lines: turn.tools });
  turn.tools = [];
}

function addLine(turn: Turn, line: ToolLine): void {
  if (turn.single) {
    turn.tools.push(line);
    while (turn.tools.length > 1 && quote(turn.tools, false).length > LIMIT) turn.tools.shift();
    return;
  }
  if (turn.tools.length && quote([...turn.tools, line], false).length > LIMIT) closeTools(turn);
  turn.tools.push(line);
}

// Результат вызова дописывается в его строку спойлером. Строка ищется в открытой цитате и в ещё не
// отправленных кусках; если цитата перестаёт влезать в сообщение, предыдущие строки закрываются
// отдельным куском, а подробности режутся, пока строка не поместится.
function attachResult(turn: Turn, toolId: string, result: { isError: boolean; text: string }): void {
  const at = turn.tools.findIndex((l) => l.toolId === toolId);
  const lines = at >= 0 ? turn.tools : turn.parts.find((p): p is Extract<Part, { kind: "tools" }> => p.kind === "tools" && p.lines.some((l) => l.toolId === toolId))?.lines;
  if (!lines) return;
  const i = lines.findIndex((l) => l.toolId === toolId);
  const line = lines[i];
  const base = toolLine(line.name!, line.input!);
  const withDetail = (budget: number) => `${base}\n${toolDetail(line.name!, line.input!, result, budget)}`;
  let budget = DETAIL_BUDGET;
  line.html = withDetail(budget);
  if (turn.single && at >= 0) {
    while (lines.length > 1 && quote(lines, false).length > LIMIT) lines.shift();
  } else if (at >= 0 && i > 0 && quote(lines, false).length > LIMIT) {
    turn.parts.push({ kind: "tools", lines: lines.slice(0, i) });
    turn.tools = lines.slice(i);
    return attachResult(turn, toolId, result);
  }
  while (quote(lines, false).length > LIMIT && budget > 100) {
    budget = Math.floor(budget / 2);
    line.html = withDetail(budget);
  }
  if (quote(lines, false).length > LIMIT) line.html = base;
}

// Отправка от имени пользователя видна всегда, остальные вызовы — только с verbose.
function place(turn: Turn, r: Rendered, verbose: boolean): void {
  if (r.kind === "card") {
    closeTools(turn);
    turn.parts.push({ kind: "text", html: r.html });
  } else if (verbose) {
    addLine(turn, { html: r.html });
  }
}

export function addBlock(turn: Turn, block: Block, verbose: boolean): void {
  switch (block.kind) {
    case "text":
      closeTools(turn);
      turn.parts.push(...chunkMd(block.markdown).map((md) => ({ kind: "text" as const, html: mdToHtml(md) })));
      return;
    case "tool":
      if (SILENT_TOOLS.has(block.name)) return;
      if (isTelegramTool(block.name)) turn.waiting.set(block.toolId, { name: block.name, input: block.input });
      else if (verbose) addLine(turn, { html: `${toolLine(block.name, block.input)}\n${toolDetail(block.name, block.input, null, DETAIL_BUDGET)}`, toolId: block.toolId, name: block.name, input: block.input });
      return;
    case "tool-result": {
      const call = turn.waiting.get(block.toolId);
      if (!call) return attachResult(turn, block.toolId, { isError: block.isError, text: block.text });
      turn.waiting.delete(block.toolId);
      const result: ToolResult = { isError: block.isError, text: block.text };
      place(turn, renderTelegramTool(call.name, call.input, result), verbose);
    }
  }
}

export function finish(turn: Turn, verbose: boolean): void {
  for (const call of turn.waiting.values()) place(turn, renderTelegramTool(call.name, call.input), verbose);
  turn.waiting.clear();
  closeTools(turn);
}

export const isEmpty = (turn: Turn) => !turn.parts.length && !turn.tools.length;

export interface Packed {
  html: string;
  // Сколько готовых кусков в сообщении; открытая цитата инструментов не считается.
  parts: number;
}

// Раскладка по сообщениям не длиннее LIMIT. Размер считается по свёрнутому виду, чтобы раскладка
// черновика и сообщений совпадала. open — включать ли открытую цитату инструментов.
export function pack(turn: Turn, { draft, open }: { draft: boolean; open: boolean }): Packed[] {
  const items: { part: Part; ready: boolean }[] = turn.parts.map((part) => ({ part, ready: true }));
  if (open && turn.tools.length) items.push({ part: { kind: "tools", lines: turn.tools }, ready: false });
  const messages: { size: number; html: string[]; parts: number }[] = [];
  for (const { part, ready } of items) {
    const size = render(part, false).length;
    let cur = messages.at(-1);
    if (!cur || (cur.html.length && cur.size + 2 + size > LIMIT)) messages.push((cur = { size: -2, html: [], parts: 0 }));
    cur.size += 2 + size;
    cur.html.push(render(part, draft));
    if (ready) cur.parts++;
  }
  return messages.map((m) => ({ html: m.html.join("\n\n"), parts: m.parts }));
}

// Отправленные сообщения снимаются с начала хода.
export function consume(turn: Turn, sent: Packed[]): void {
  turn.parts.splice(0, sent.reduce((n, m) => n + m.parts, 0));
}
