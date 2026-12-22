// Раздел «Мониторинг чатов» закрытой страницы: правила run/watch.json и их состояние.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ROOT, RUN_DIR, telegram } from "../config.ts";
import { pidAlive } from "../core/registry.ts";
import { readGroups } from "../groups.ts";
import { errorMessage } from "../util.ts";
import { CONFIG_PATH, DEFAULTS, entriesOf, readRules, saveRules, type Rule } from "../watch/config.ts";
import { readStates, readStatus } from "../watch/status.ts";
import { telethonPython } from "../watch/user.ts";

interface Target {
  id: string;
  title: string;
  running: boolean;
}

interface TargetGroup {
  chat: number;
  title: string;
  targets: Target[];
}

// Разговоры, которые уже есть у бота: в них доставка возможна сразу.
function targetGroups(): TargetGroup[] {
  const file = path.join(RUN_DIR, "bot-state.json");
  const conversations: Record<string, { title?: string; name?: string; coordinator?: string; running: boolean }> =
    fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).conversations : {};
  const groups: TargetGroup[] = [
    ...readGroups().filter((g) => g.enabled).map((g) => ({ chat: g.chatId, title: g.title, targets: [] })),
    ...[...telegram.allowed].map((chat) => ({ chat, title: `Личка с ботом (${chat})`, targets: [] })),
  ];
  for (const [id, c] of Object.entries(conversations).reverse()) {
    const [chat, thread] = id.split("_");
    const title = c.coordinator ?? c.title ?? c.name ?? (thread === "0" ? "General" : `Тема ${thread}`);
    groups.find((g) => String(g.chat) === chat)?.targets.push({ id, title, running: c.running });
  }
  for (const g of groups) g.targets.sort((a, b) => Number(b.id.endsWith("_0")) - Number(a.id.endsWith("_0")) || Number(b.running) - Number(a.running));
  return groups.filter((g) => g.targets.length);
}

export function watchSnapshot() {
  let rules: Rule[] = [];
  let configError: string | undefined;
  try {
    rules = readRules();
  } catch (e) {
    configError = `run/watch.json: ${errorMessage(e)}`;
  }
  const status = readStatus();
  const running = !!status && pidAlive(status.pid);
  const states = readStates();
  const feeds = entriesOf(rules).map((e) => ({
    rule: e.key.slice(0, e.key.lastIndexOf(`|${e.chat}|`)), chat: e.chat,
    delivered: states[e.key]?.delivered, ...(running ? status.feeds[e.key] : {}),
  }));
  return {
    rules, feeds, defaults: DEFAULTS, groups: targetGroups(),
    error: configError ?? (running ? status.configError ?? status.connection
      : rules.length ? "Бот не ведёт мониторинг: не запущен или ещё не перезапущен" : undefined),
  };
}

// before — правило, каким его видела страница; null — новое.
export function changeRule(body: Record<string, unknown>, file = CONFIG_PATH): void {
  const { action, before, rule } = body as { action?: unknown; before?: Rule | null; rule?: Rule };
  const rules = readRules(file);
  const at = before ? rules.findIndex((r) => r.name === before.name) : -1;
  if (before && JSON.stringify(rules[at]) !== JSON.stringify(before)) throw new Error("Правило изменилось. Обновите страницу.");
  if (action === "delete" && before) rules.splice(at, 1);
  else if (action === "save" && rule) {
    if (before && rule.name !== before.name) throw new Error("Название правила не меняется");
    if (before) rules[at] = rule;
    else rules.push(rule);
  } else throw new Error("Неизвестное действие");
  saveRules(rules, file);
}

const DIALOGS_TTL_MS = 5 * 60_000;
let cache: { at: number; list: Promise<unknown> } | undefined;

// Чаты аккаунта пользователя для выбора в правиле.
export function dialogs(): Promise<unknown> {
  if (cache && Date.now() - cache.at < DIALOGS_TTL_MS) return cache.list;
  const list = (async () => {
    try {
      const { stdout } = await promisify(execFile)(telethonPython(), ["-I", path.join(ROOT, "src/watch/dialogs.py")],
        { timeout: 40_000, maxBuffer: 16 * 1024 * 1024 });
      return JSON.parse(stdout) as unknown;
    } catch (e) {
      cache = undefined;
      const stderr = (e as { stderr?: string }).stderr?.trim().split("\n").at(-1);
      throw new Error(`Не удалось получить список чатов: ${stderr || errorMessage(e)}`);
    }
  })();
  cache = { at: Date.now(), list };
  return list;
}
