// События хуков cc-plugin: строки «<id разговора>\t<JSON хука>» в run/hooks.log.
import path from "node:path";
import { RUN_DIR } from "../config.ts";
import { errorMessage, fileSize, readLines } from "../util.ts";

export const HOOKS_LOG = path.join(RUN_DIR, "hooks.log");

export interface HookEvent {
  hook_event_name: string;
  codex?: boolean;
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  notification_type?: string;
  message?: string;
  tool_name?: string;
  tool_input?: { questions?: unknown };
  tool_use_id?: string;
  // SendFile от cc-plugin/send-file.
  request_id?: string;
  files?: string[];
  // NewTopic от cc-plugin/new-topic.
  title?: string;
  task?: string;
}

let pos = 0;

// Пропустить события, накопившиеся, пока бот не работал.
export function skipOldHooks(): void {
  pos = fileSize(HOOKS_LOG) ?? 0;
}

export function readHooks(): { id: string; event: HookEvent }[] {
  const size = fileSize(HOOKS_LOG);
  if (size === null) return [];
  if (size < pos) pos = 0;
  const read = readLines(HOOKS_LOG, pos);
  pos = read.pos;
  const out: { id: string; event: HookEvent }[] = [];
  for (const line of read.lines) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    try {
      out.push({ id: line.slice(0, tab), event: JSON.parse(line.slice(tab + 1)) });
    } catch (e) {
      console.error(`[hooks] ${errorMessage(e)}`);
    }
  }
  return out;
}
