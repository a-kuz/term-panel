// Лимиты подписки Claude: тот же запрос, что делает /usage в claude, с OAuth-токеном claude из keychain.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface UsageWindow {
  // Процент использованного лимита.
  percent: number;
  resetsAt: Date | null;
}

export interface Usage {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  sevenDayOpus: UsageWindow | null;
  sevenDaySonnet: UsageWindow | null;
}

interface RawWindow {
  utilization?: number | null;
  utilization_precise?: number | null;
  resets_at?: string | null;
}

async function accessToken(): Promise<string> {
  const { stdout } = await run("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"]);
  const token = JSON.parse(stdout).claudeAiOauth?.accessToken;
  if (!token) throw new Error("в keychain нет OAuth-токена claude");
  return token;
}

const window = (w: RawWindow | null | undefined): UsageWindow | null => {
  const percent = w?.utilization_precise ?? w?.utilization;
  return typeof percent === "number" ? { percent, resetsAt: w?.resets_at ? new Date(w.resets_at) : null } : null;
};

export async function planUsage(): Promise<Usage> {
  const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
    headers: { authorization: `Bearer ${await accessToken()}`, "anthropic-beta": "oauth-2025-04-20" },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401) throw new Error("OAuth-токен claude истёк: claude обновит его при следующем запросе");
  if (!res.ok) throw new Error(`usage ${res.status}`);
  const data = (await res.json()) as Record<string, RawWindow | null>;
  return {
    fiveHour: window(data.five_hour),
    sevenDay: window(data.seven_day),
    sevenDayOpus: window(data.seven_day_opus),
    sevenDaySonnet: window(data.seven_day_sonnet),
  };
}
