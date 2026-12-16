// Обрыв связи с API (Connection lost, ECONNRESET, 529 и другие server_error) завершает ход без хука
// Stop: в транскрипте остаётся запись isApiErrorMessage, и сессия ждёт, пока ей напишут. Watchdog
// пишет ей «продолжай» сам: с паузой, пока не пришёл другой ввод, и не бесконечно.
import { conversation } from "./store.ts";
import { live, endTurn } from "./live.ts";
import { emit } from "./events.ts";
import { busySessions } from "./registry.ts";
import { deliver, isAlive } from "./sessions.ts";

// Пауза перед попыткой по номеру подряд идущего обрыва; после последней watchdog сдаётся.
export const RETRY_DELAYS = [20_000, 90_000, 300_000];
// Сколько попыток за час, даже если между обрывами claude успевал ответить.
const HOURLY_LIMIT = 10;
// Запись старше этого — давний обрыв, прочитанный при подхвате транскрипта.
const FRESH_MS = 15 * 60_000;

interface Watch {
  // Обрывы подряд, без нормального ответа между ними.
  streak: number;
  recent: number[];
  timer?: NodeJS.Timeout;
}

const watches = new Map<string, Watch>();
const watch = (id: string) => watches.get(id) ?? watches.set(id, { streak: 0, recent: [] }).get(id)!;

export interface ApiErrorRecord {
  error?: string;
  text: string;
  timestamp?: string;
}

export const retryable = (r: ApiErrorRecord) => r.error === "server_error";

export const retryPrompt = (text: string) =>
  `Предыдущий ответ оборвался ошибкой API: «${text.trim()}». Продолжай с того места, где остановился.`;

// Ход кончился ошибкой API.
export function onApiError(id: string, r: ApiErrorRecord, now = Date.now()): void {
  if (live(id).busy) endTurn(id);
  if (!retryable(r)) return;
  const at = r.timestamp ? Date.parse(r.timestamp) : now;
  if (now - at > FRESH_MS) return;
  const w = watch(id);
  clearTimeout(w.timer);
  w.recent = w.recent.filter((t) => now - t < 3600_000);
  const delay = RETRY_DELAYS[w.streak];
  if (delay === undefined || w.recent.length >= HOURLY_LIMIT) {
    emit({ type: "api-error", id, message: r.text, retryIn: null, attempt: w.streak });
    return;
  }
  w.streak++;
  w.recent.push(now);
  emit({ type: "api-error", id, message: r.text, retryIn: delay, attempt: w.streak });
  w.timer = setTimeout(() => void retry(id, r.text), delay);
}

async function retry(id: string, text: string): Promise<void> {
  const c = conversation(id);
  if (!c?.running || live(id).busy || !(await isAlive(id))) return;
  if (c.claudeSession && busySessions().has(c.claudeSession)) return;
  deliver(id, retryPrompt(text));
}

// Новый ход отменяет ожидающую попытку: claude уже получил ввод.
export function onTurnStart(id: string): void {
  clearTimeout(watches.get(id)?.timer);
}

// Обычная запись ответа claude: серия обрывов кончилась.
export function onAnswer(id: string): void {
  const w = watches.get(id);
  if (w) w.streak = 0;
}

export function resetWatch(id: string): void {
  clearTimeout(watches.get(id)?.timer);
  watches.delete(id);
}
