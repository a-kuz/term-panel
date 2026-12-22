// Рабочее состояние разговоров, которое не переживает перезапуск бота.
import { emit } from "./events.ts";
import { onTurnStart } from "./watchdog.ts";
import type { PendingQuestion } from "./questions.ts";

// done: дошёл ли текст до claude.
export interface Input {
  text: string;
  done: (ok: boolean) => void;
}

export interface Live {
  // Был SessionStart: claude принимает ввод.
  ready: boolean;
  readyTimer?: NodeJS.Timeout;
  // Ввод, пришедший до готовности claude.
  pending: Input[];
  inputBuf: Input[];
  inputTimer?: NodeJS.Timeout;
  busy: boolean;
  busySince: number;
  // AskUserQuestion, который ждёт ответа.
  question?: PendingQuestion;
}

const lives = new Map<string, Live>();

export function live(id: string): Live {
  let l = lives.get(id);
  if (!l) lives.set(id, (l = { ready: false, pending: [], inputBuf: [], busy: false, busySince: 0 }));
  return l;
}

// Вопрос, оставшийся без ответа: ход кончился или прерван Esc (тогда Stop не приходит, и вопрос
// снимается при следующем запросе).
function dropQuestion(id: string, l: Live): void {
  if (!l.question) return;
  emit({ type: "question-closed", id, requestId: l.question.requestId });
  l.question = undefined;
}

export function beginTurn(id: string): void {
  const l = live(id);
  dropQuestion(id, l);
  onTurnStart(id);
  l.busy = true;
  l.busySince = Date.now();
  emit({ type: "turn-start", id });
}

export function endTurn(id: string): void {
  const l = live(id);
  l.busy = false;
  l.busySince = 0;
  emit({ type: "turn-end", id });
  dropQuestion(id, l);
}

export function turnState(id: string): { busy: boolean; since: number } {
  const l = live(id);
  return { busy: l.busy, since: l.busySince };
}
