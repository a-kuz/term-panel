// События ядра для каналов (Telegram, веб-чат). Канал подписывается и сам решает, как их показать.
import { errorMessage } from "../util.ts";
import type { Question } from "./questions.ts";

export type Block =
  | { kind: "text"; markdown: string }
  | { kind: "tool"; toolId: string; name: string; input: Record<string, unknown> }
  // Картинки результата (скриншоты, Read файла изображения) — base64.
  | { kind: "tool-result"; toolId: string; isError: boolean; text: string; images: ToolImage[] };

export interface ToolImage {
  mediaType: string;
  data: string;
}

export type CoreEvent =
  // claude запустился и принимает ввод.
  | { type: "ready"; id: string; cwd: string; sessionId: string }
  // claude не запустился за 8 секунд: скорее всего, ждёт ответа на экране.
  | { type: "not-started"; id: string }
  // Ввод пришёл, когда claude не работал, и ядро запустило его само.
  | { type: "autostart"; id: string; cwd: string }
  | { type: "turn-start"; id: string }
  // Очередной блок хода из транскрипта: текст целиком, вызов инструмента или его результат.
  | { type: "block"; id: string; block: Block }
  | { type: "turn-end"; id: string }
  // claude назвал разговор (сам или командой /rename).
  | { type: "title"; id: string; title: string }
  // claude ждёт решения пользователя: разрешение, выбор в меню.
  | { type: "attention"; id: string; message: string | null }
  // AskUserQuestion: claude ждёт ответа через answerQuestion.
  | { type: "question"; id: string; requestId: string; questions: Question[] }
  | { type: "question-closed"; id: string; requestId: string }
  // claude отправляет файлы в чат (cc-plugin/send-file): канал отвечает через filesSent.
  | { type: "files"; id: string; requestId: string; files: string[] }
  // claude открывает новую тему с задачей (cc-plugin/new-topic): канал отвечает через topicOpened.
  | { type: "new-topic"; id: string; requestId: string; title: string; task: string }
  // Сообщение другой сессии claude (SendMessage), пришедшее этому разговору.
  | { type: "peer"; id: string; from: string; body: string }
  | { type: "exited"; id: string; attached: boolean }
  // Сервер rex перезапускался, и ядро само продолжило разговор в новой вкладке.
  | { type: "restarted"; id: string }
  // Ход оборвался ошибкой связи с API: watchdog напишет «продолжай» через retryIn мс, null — сдался.
  | { type: "api-error"; id: string; message: string; retryIn: number | null; attempt: number }
  | { type: "error"; id: string; message: string };

type Listener = (event: CoreEvent) => void;

const listeners = new Set<Listener>();

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emit(event: CoreEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (e) {
      console.error(`[event ${event.type} ${event.id}] ${errorMessage(e)}`);
    }
  }
}
