// Сообщения одного чата для одного разговора: пачка, доставка, последний доставленный id.
import { clip, errorMessage, oneLine } from "../util.ts";
import type { Entry } from "./config.ts";

// Разговор не принимает ввод: остановлен или ждёт выбора на экране.
export const HOLD_MS = 15_000;
const HELD = "разговор остановлен или ждёт выбора на экране, сообщения ждут";
const RETRY_MS = [30_000, 60_000, 120_000, 300_000];

export interface ChatMessage {
  id: number;
  name: string;
  text: string;
  media?: string;
  replyTo?: number;
  edited?: boolean;
  // Написал сам пользователь.
  own?: boolean;
  // Упоминание пользователя или ответ ему.
  mentioned?: boolean;
  // Позиция в журнале сразу за этим сообщением.
  pos?: number;
}

export interface Cursor {
  id: number;
  pos?: number;
}

// Начатая доставка: после сбоя по транскрипту видно, дошла ли она.
export interface Attempt extends Cursor {
  text: string;
  transcript: string | null;
  from: number;
}

// Последнее доставленное сообщение; его показывает админка.
export interface Delivered {
  id: number;
  at: number;
  text: string;
}

export interface FeedState extends Cursor {
  attempt?: Attempt;
  delivered?: Delivered;
}

export interface FeedDeps {
  accepts(): Promise<boolean>;
  send(text: string): Promise<boolean>;
  // Место в транскрипте, после которого искать текст.
  mark(): { transcript: string | null; from: number };
  landed(attempt: Attempt): boolean;
  save(state: FeedState): void;
  // Изменились pending или problem.
  changed?(): void;
}

// Управляющие символы из чужого текста закрыли бы bracketed paste и попали бы в терминал как клавиши.
const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

// Следующие строки сообщения идут с отступом: строка «[метка] Имя:» с начала строки бывает только от бота.
export function formatMessage(label: string, chat: number, m: ChatMessage): string {
  const notes = [m.own && "я", m.edited && "правка", m.replyTo && `ответ на ${m.replyTo}`].filter(Boolean).join(", ");
  const media = m.media ? `[${m.media} chat=${chat} message_id=${m.id}]` : "";
  const text = clean(m.text).trim().replace(/[\n\u2028\u2029]/g, "\n  ");
  return `[${label}] ${oneLine(clean(m.name)) || "?"}${notes ? ` (${notes})` : ""}: ${[media, text].filter(Boolean).join(" ")}`;
}

export class Feed {
  entry: Entry;
  state: FeedState | undefined;
  private deps: FeedDeps;
  // Почему пачка не доставлена.
  problem?: string;
  private pending: ChatMessage[] = [];
  // Последнее прочитанное, включая ещё не доставленное.
  private seen: Cursor | undefined;
  // Первое сообщение пачки, которое будит разговор; 0 — в пачке только контекст.
  private first = 0;
  private last = 0;
  private addressed = false;
  private notBefore = 0;
  private failures = 0;
  private sending = false;
  private closed = false;
  private timer?: NodeJS.Timeout;

  constructor(entry: Entry, state: FeedState | undefined, deps: FeedDeps) {
    this.entry = entry;
    this.state = state;
    this.deps = deps;
    this.settleAttempt();
    this.seen = this.state;
  }

  // Первое включение: пересылается только то, что придёт после cursor.
  baseline(cursor: Cursor): void {
    if (this.state) return;
    this.commit(cursor);
    this.seen = cursor;
  }

  cursor(): Cursor | undefined {
    return this.seen;
  }

  get waiting(): number {
    return this.pending.length;
  }

  add(m: ChatMessage): void {
    if (this.closed || !this.seen || (!m.edited && m.id <= this.seen.id)) return;
    this.seen = { id: Math.max(this.seen.id, m.id), pos: m.pos ?? this.seen.pos };
    const addressed = this.isAddressed(m);
    if ((this.entry.mode === "mentions" && !addressed) || (this.entry.own === "skip" && m.own)) {
      // Пропущенное не читается заново после перезапуска, если до него всё доставлено.
      if (!this.pending.length && !this.state!.attempt) this.commit(this.seen);
      return;
    }
    this.pending.push(m);
    this.touch(m, Date.now());
    this.schedule();
    this.deps.changed?.();
  }

  private isAddressed(m: ChatMessage): boolean {
    const text = m.text.toLowerCase();
    return !!m.mentioned || this.entry.words.some((w) => text.includes(w.toLowerCase()));
  }

  private touch(m: ChatMessage, now: number): void {
    this.last = now;
    if (m.own && this.entry.own === "context") return;
    this.first ||= now;
    this.addressed ||= this.isAddressed(m);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.closed || this.sending || !this.first) return;
    const { quiet, addressedQuiet, cap } = this.entry;
    const pause = (this.addressed ? Math.min(addressedQuiet, quiet) : quiet) * 1000;
    const due = Math.max(Math.min(this.last + pause, this.first + cap * 1000), this.notBefore);
    this.timer = setTimeout(() => void this.flush(), Math.max(0, due - Date.now()));
  }

  private commit({ id, pos }: Cursor, delivered = this.state?.delivered): void {
    this.state = { id, ...(pos === undefined ? {} : { pos }), ...(delivered ? { delivered } : {}) };
    // Чат убрали из правила, пока шла доставка: его состояние уже удалено.
    if (!this.closed) this.deps.save(this.state);
  }

  // Незавершённая доставка, текст которой есть в транскрипте, считается доставленной.
  private settleAttempt(): boolean {
    const attempt = this.state?.attempt;
    if (!attempt || !this.deps.landed(attempt)) return false;
    this.commit(attempt);
    return true;
  }

  private async flush(): Promise<void> {
    this.sending = true;
    try {
      if (!(await this.deps.accepts())) {
        if (this.problem !== HELD) console.error(`[watch ${this.entry.label}] ${HELD}`);
        this.problem = HELD;
        this.notBefore = Date.now() + HOLD_MS;
        return;
      }
      if (this.closed) return;
      if (this.state?.attempt) {
        const { id, pos } = this.state.attempt;
        if (this.settleAttempt()) {
          this.drop(this.pending.filter((m) => (pos === undefined ? m.id <= id : (m.pos ?? 0) <= pos)).length);
          return;
        }
      }
      const count = this.pending.length;
      const { label, chat } = this.entry;
      const text = this.pending.map((m) => formatMessage(label, chat, m)).join("\n");
      const cursor = this.seen!;
      this.state = { ...this.state!, attempt: { id: cursor.id, pos: cursor.pos, text, ...this.deps.mark() } };
      this.deps.save(this.state);
      if (await this.deps.send(text)) {
        const last = this.pending[count - 1];
        this.commit(cursor, { id: last.id, at: Date.now(), text: clip(oneLine(formatMessage(label, chat, last)), 160) });
        this.drop(count);
        console.error(`[watch ${this.entry.label}] доставлено ${count}, до id ${cursor.id}`);
      } else this.failed("не доставлено");
    } catch (e) {
      this.failed(errorMessage(e));
    } finally {
      this.sending = false;
      this.schedule();
      this.deps.changed?.();
    }
  }

  // Остаток, пришедший во время доставки, — новая пачка.
  private drop(count: number): void {
    this.pending.splice(0, count);
    this.failures = 0;
    this.problem = undefined;
    this.notBefore = 0;
    this.first = 0;
    this.addressed = false;
    for (const m of this.pending) this.touch(m, Date.now());
  }

  private failed(reason: string): void {
    const delay = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)];
    this.notBefore = Date.now() + delay;
    this.problem = reason;
    console.error(`[watch ${this.entry.label}] ${reason}, повтор через ${delay / 1000} с`);
  }
}
