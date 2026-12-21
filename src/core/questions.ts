// Вопросы AskUserQuestion. Хук cc-plugin/ask.sh держит вызов, пока в ANSWERS_DIR не появится файл
// <tool_use_id>.json с его выводом: allow и исходные вопросы с ответами в updatedInput.
import fs from "node:fs";
import path from "node:path";
import { RUN_DIR } from "../config.ts";
import { emit } from "./events.ts";
import { live } from "./live.ts";

export const ANSWERS_DIR = path.join(RUN_DIR, "answers");

export interface Question {
  question: string;
  header: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
}

export interface PendingQuestion {
  requestId: string;
  input: { questions?: unknown };
}

const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value : []);

export function parseQuestions(input: { questions?: unknown }): Question[] {
  return records(input.questions).map((q) => ({
    question: String(q.question ?? ""),
    header: String(q.header ?? ""),
    options: records(q.options).map((o) => ({
      label: String(o.label ?? ""),
      description: o.description == null ? undefined : String(o.description),
    })),
    multiSelect: q.multiSelect === true,
  }));
}

export function askQuestion(id: string, requestId: string, input: { questions?: unknown }): void {
  live(id).question = { requestId, input };
  emit({ type: "question", id, requestId, questions: parseQuestions(input) });
}

// Ответ ждущему скрипту cc-plugin: файл появляется целиком.
export function writeAnswer(name: string, body: string): void {
  fs.mkdirSync(ANSWERS_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(ANSWERS_DIR, name);
  fs.writeFileSync(file + ".tmp", body, { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}

// answers: текст вопроса → выбранные метки или свой ответ. null — отвечать в терминале.
// false, если вопрос уже закрыт.
export function answerQuestion(id: string, requestId: string, answers: Record<string, string> | null): boolean {
  const l = live(id);
  if (l.question?.requestId !== requestId) return false;
  const output = answers && {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: { ...l.question.input, answers },
    },
  };
  writeAnswer(`${requestId}.json`, output ? JSON.stringify(output) : "");
  l.question = undefined;
  return true;
}

// Итог отправки файлов для cc-plugin/send-file: «ok …» или текст ошибки.
export function filesSent(requestId: string, result: string): void {
  if (/^[\w-]+$/.test(requestId)) writeAnswer(`send-${requestId}.txt`, result);
}

// Итог открытия темы для cc-plugin/new-topic: «ok …» или текст ошибки.
export function topicOpened(requestId: string, result: string): void {
  if (/^[\w-]+$/.test(requestId)) writeAnswer(`topic-${requestId}.txt`, result);
}

// Ответы, которые некому забрать: хук прерван раньше, чем ответ записан.
export function clearAnswers(): void {
  fs.rmSync(ANSWERS_DIR, { recursive: true, force: true });
}
