import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import https from "node:https";
import type http from "node:http";
import { PUBLIC_HOST, ROOT, RUN_DIR, telegram } from "../config.ts";
import { candidates, getProfile, profiles, readGroups, saveGroups, validChatId, type Candidate, type Group } from "../groups.ts";
import { readJson, send } from "./http.ts";
import { changeRule, dialogs, watchSnapshot } from "./watch.ts";

export function adminPath(): string {
  const file = path.join(RUN_DIR, "admin.key");
  fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(24).toString("base64url"), { mode: 0o600, flag: "wx" });
  const key = fs.readFileSync(file, "utf8").trim();
  if (!/^[\w-]{32}$/.test(key)) throw new Error("Проверьте ключ админки");
  return "/ai/" + key;
}

export const adminUrl = () => `https://${PUBLIC_HOST}${adminPath()}/`;

export function chatRef(ref: string): string | number {
  const value = ref.trim();
  if (/^-\d+$/.test(value) && validChatId(Number(value))) return Number(value);
  const privateLink = value.match(/^(?:https?:\/\/)?t\.me\/c\/(\d+)(?:[/?].*)?$/i);
  if (privateLink && validChatId(Number("-100" + privateLink[1]))) return Number("-100" + privateLink[1]);
  const handle = value.match(/^(?:@|(?:https?:\/\/)?t\.me\/)([\w]+)(?:[/?].*)?$/i);
  if (handle) return "@" + handle[1];
  throw new Error("Укажите ID группы, @имя или ссылку на сообщение в ней");
}

const agent = new https.Agent({ proxyEnv: { HTTPS_PROXY: process.env.HTTPS_PROXY || "http://127.0.0.1:8080" } });
function lookup<T>(method: "getChat" | "getChatMember" | "getMe", body: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.request({
      agent, hostname: "api.telegram.org", path: `/bot${telegram.token}/${method}`,
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(12000),
    }, res => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { raw += chunk; });
      res.on("error", reject);
      res.on("end", () => {
        try {
          const reply = JSON.parse(raw);
          if (reply.ok) resolve(reply.result);
          else reject(new Error("Группа недоступна. Добавьте бота и проверьте ID."));
        } catch { reject(new Error("Некорректный ответ Telegram")); }
      });
    });
    req.on("error", () => reject(new Error("Не удалось подключиться к Telegram")));
    req.end(JSON.stringify(body));
  });
}

export async function inspectChat(ref: string): Promise<Candidate> {
  const [chat, bot] = await Promise.all([
    lookup<{ id: number; type: string; title: string; is_forum?: boolean }>("getChat", { chat_id: chatRef(ref) }),
    lookup<{ id: number }>("getMe", {}),
  ]);
  if (!validChatId(chat.id) || !["group", "supergroup"].includes(chat.type)) throw new Error("Нужна группа Telegram");
  const member = await lookup<{ status: string; can_manage_topics?: boolean }>("getChatMember", { chat_id: chat.id, user_id: bot.id });
  if (member.status !== "administrator") throw new Error("Назначьте бота администратором группы, чтобы он получал сообщения");
  if (chat.is_forum && !member.can_manage_topics) throw new Error("Дайте боту право управлять темами");
  return { chatId: chat.id, title: chat.title, forum: !!chat.is_forum };
}

function snapshot() {
  const groups = readGroups();
  const file = path.join(RUN_DIR, "bot-state.json");
  const conversations: Record<string, { running: boolean }> = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8")).conversations : {};
  const stats = groups.map(group => {
    const topics = Object.entries(conversations).filter(([id]) => id.startsWith(group.chatId + "_"));
    return { ...group, topics: topics.length, running: topics.filter(([, c]) => c.running).length };
  });
  return { groups: stats, candidates: candidates(groups), profiles, bot: "akuz_claude_laptop_bot" };
}

export async function changeGroup(body: Record<string, unknown>, file?: string, inspect = inspectChat): Promise<void> {
  const { action, chatId, profile, enabled } = body;
  if (!validChatId(chatId)) throw new Error("Некорректный ID группы");
  const existing = readGroups(file).find(g => g.chatId === chatId);
  if (action === "remove") {
    if (!existing) throw new Error("Группа уже отключена");
    saveGroups(readGroups(file).filter(g => g.chatId !== chatId), file);
    return;
  }
  if (action !== "save" || typeof profile !== "string" || !getProfile(profile) || typeof enabled !== "boolean") {
    throw new Error("Выберите профиль из списка");
  }
  const verified = enabled && !existing?.enabled ? await inspect(String(chatId)) : existing;
  if (!verified || verified.chatId !== chatId) throw new Error("Сначала подключите группу");
  const groups = readGroups(file);
  const i = groups.findIndex(g => g.chatId === chatId);
  if (JSON.stringify(groups[i]) !== JSON.stringify(existing)) throw new Error("Настройки изменились. Обновите список.");
  const group: Group = { ...existing, chatId, title: verified.title, forum: verified.forum ?? true, profile, enabled };
  if (i < 0) groups.push(group);
  else groups[i] = group;
  saveGroups(groups, file);
}

export async function handleAdmin(req: http.IncomingMessage, res: http.ServerResponse, route: string): Promise<void> {
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const assets: Record<string, string> = { "/": "text/html", "/admin.css": "text/css", "/admin.js": "text/javascript", "/watch.js": "text/javascript" };
  if (req.method === "GET" && Object.hasOwn(assets, route)) {
    const file = route === "/" ? "admin.html" : route.slice(1);
    return send(res, 200, fs.readFileSync(path.join(ROOT, "public", file), "utf8"), { "content-type": assets[route] + "; charset=utf-8" });
  }
  if (req.method === "GET" && route === "/groups") return send(res, 200, snapshot());
  if (req.method === "GET" && route === "/watch") return send(res, 200, watchSnapshot());
  if (req.method === "GET" && route === "/dialogs") return send(res, 200, await dialogs());
  if (req.method !== "POST" || !["/groups", "/inspect", "/watch"].includes(route)) return send(res, 404, "not found");
  if (!req.headers["content-type"]?.startsWith("application/json")) return send(res, 415, "JSON");
  try {
    const body = await readJson(req);
    if (!body || Array.isArray(body) || typeof body !== "object") throw new Error("Нужен объект JSON");
    if (route === "/inspect") return send(res, 200, await inspectChat(String(body.ref ?? "")));
    if (route === "/watch") {
      changeRule(body);
      return send(res, 200, watchSnapshot());
    }
    await changeGroup(body);
    send(res, 200, snapshot());
  } catch (e) {
    send(res, 400, { error: e instanceof Error ? e.message : "Не удалось изменить привязку" });
  }
}
