// Telegram-бот: каждая тема форум-группы — отдельный Claude Code в tmux-сессии cc-<id темы>.
// Ввод: текст темы вставляется в claude через tmux. Вывод: ответы читаются из jsonl-транскрипта,
// события (старт, конец хода, запрос разрешения) приходят от хуков плагина cc-plugin.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const RUN_DIR = path.join(ROOT, "run");
const STATE_PATH = path.join(RUN_DIR, "bot-state.json");
const EVENTS_PATH = path.join(RUN_DIR, "hooks.log");
const UPLOADS_DIR = path.join(RUN_DIR, "uploads");
const PLUGIN_DIR = path.join(ROOT, "cc-plugin");
const PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects");

function loadEnvFile(file) {
  const env = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

const ENV = { ...process.env, ...loadEnvFile(path.join(ROOT, "bot.env")) };
const TOKEN = ENV.BOT_TOKEN;
const CHAT_ID = Number(ENV.CHAT_ID);
const ALLOWED = new Set(String(ENV.ALLOWED_USERS || "").split(",").map((s) => Number(s.trim())).filter(Boolean));
const DEFAULT_CWD = expandHome(ENV.DEFAULT_CWD || "~");
const DEFAULT_LAUNCH = ENV.LAUNCH || "claude";
const TMUX = ENV.TMUX_BIN || "/opt/homebrew/bin/tmux";
const SHELL = ENV.SHELL || "/bin/zsh";
const PUBLIC_HOST = ENV.PUBLIC_HOST || "term.a-kuz.online";
// Узкий терминал: экран и кнопки читаются с телефона.
const TMUX_WIDTH = ENV.TMUX_WIDTH || "60";
const TMUX_HEIGHT = ENV.TMUX_HEIGHT || "50";

if (!TOKEN || !CHAT_ID || !ALLOWED.size) {
  console.error("bot.env: нужны BOT_TOKEN, CHAT_ID, ALLOWED_USERS");
  process.exit(1);
}

function expandHome(p) {
  if (!p || p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

function shortHome(p) {
  const home = os.homedir();
  return p === home ? "~" : p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function panelLink(session) {
  try {
    const { prefix } = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
    return `https://${PUBLIC_HOST}/${prefix}/#${encodeURIComponent(session)}`;
  } catch {
    return null;
  }
}

// --- состояние ---

const state = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) : { offset: 0, topics: {} };
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(STATE_PATH + ".tmp", JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(STATE_PATH + ".tmp", STATE_PATH);
  }, 300);
}

// Рабочие поля темы, которые не переживают перезапуск бота.
const live = new Map();
function rt(thread) {
  if (!live.has(thread)) live.set(thread, { pending: [], inputBuf: [], inputTimer: null, outbox: [], busySince: 0, readyWaiter: null });
  return live.get(thread);
}

function topic(thread) {
  if (!state.topics[thread]) {
    state.topics[thread] = { cwd: DEFAULT_CWD, launch: DEFAULT_LAUNCH, verbose: true, running: false };
    saveState();
  }
  return state.topics[thread];
}

const sessionName = (thread) => state.topics[thread]?.tmux || `cc-${thread}`;
const paneTarget = (thread) => state.topics[thread]?.pane || `=${sessionName(thread)}:`;

// --- Telegram API ---

async function api(method, params = {}, attempt = 0) {
  let res;
  try {
    res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(method === "getUpdates" ? 70_000 : 30_000),
    });
  } catch (e) {
    if (attempt < 3 && method !== "getUpdates") { await sleep(2000); return api(method, params, attempt + 1); }
    throw e;
  }
  const data = await res.json();
  if (data.ok) return data.result;
  if (data.error_code === 429 && attempt < 5) {
    await sleep(((data.parameters?.retry_after ?? 3) + 1) * 1000);
    return api(method, params, attempt + 1);
  }
  const err = new Error(`${method}: ${data.description}`);
  err.description = data.description;
  throw err;
}

// Отправка в тему: HTML, при ошибке разметки — тем же текстом без неё.
async function sendHtml(thread, html, extra = {}) {
  const params = { chat_id: CHAT_ID, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra };
  if (thread) params.message_thread_id = Number(thread);
  try {
    return await api("sendMessage", params);
  } catch (e) {
    if (!/parse entities|can't find end/i.test(e.description || "")) throw e;
    delete params.parse_mode;
    params.text = html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    return api("sendMessage", params);
  }
}

const say = (thread, html, extra) => sendHtml(thread, html, extra).catch((e) => console.error(`[send] ${e.message}`));

// --- Markdown → Telegram HTML ---

function inlineMd(text) {
  const codes = [];
  let s = text.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = esc(s);
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => `<a href="${u.replace(/"/g, "&quot;")}">${t}</a>`);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  s = s.replace(/^(#{1,6})\s+(.+)$/gm, "<b>$2</b>");
  s = s.replace(/^(\s*)[-*]\s+/gm, "$1• ");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
}

function mdToHtml(md) {
  const out = [];
  let prose = [];
  let block = null; // { lang, lines } — блок кода или таблица
  const flushProse = () => { if (prose.length) out.push(inlineMd(prose.join("\n"))); prose = []; };
  const flushBlock = () => {
    if (!block) return;
    const body = esc(block.lines.join("\n"));
    out.push(block.lang ? `<pre><code class="language-${esc(block.lang)}">${body}</code></pre>` : `<pre>${body}</pre>`);
    block = null;
  };
  for (const line of md.split("\n")) {
    if (block?.fence) {
      if (/^\s*```\s*$/.test(line)) flushBlock();
      else block.lines.push(line);
      continue;
    }
    const fence = line.match(/^\s*```\s*([\w+-]*)/);
    if (fence) { flushProse(); flushBlock(); block = { fence: true, lang: fence[1], lines: [] }; continue; }
    if (/^\s*\|/.test(line)) {
      if (!block) { flushProse(); block = { lang: "", lines: [] }; }
      block.lines.push(line);
      continue;
    }
    flushBlock();
    prose.push(line);
  }
  flushProse();
  flushBlock();
  return out.join("\n");
}

// Режет markdown на куски по строкам; блок кода, попавший на разрез, закрывается и открывается заново.
function chunkMd(md, limit = 3000) {
  const chunks = [];
  let cur = [];
  let len = 0;
  let fence = null;
  const push = () => {
    if (!cur.length) return;
    if (fence !== null) cur.push("```");
    chunks.push(cur.join("\n"));
    cur = fence !== null ? ["```" + fence] : [];
    len = 0;
  };
  for (let line of md.split("\n")) {
    while (line.length > limit) {
      push();
      cur.push(line.slice(0, limit));
      line = line.slice(limit);
      push();
    }
    if (len + line.length + 1 > limit) push();
    cur.push(line);
    len += line.length + 1;
    const f = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (f) fence = fence === null ? f[1] : null;
  }
  if (cur.length && !(cur.length === 1 && fence !== null && cur[0].startsWith("```"))) {
    chunks.push(cur.join("\n"));
  }
  return chunks.filter((c) => c.trim());
}

// --- tmux ---

const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT|TMUX)/.test(k)));

function tmux(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(TMUX, args, { timeout: 10_000, env: CHILD_ENV }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

async function hasSession(name) {
  try { await tmux(["has-session", "-t", `=${name}`]); return true; } catch { return false; }
}

async function capture(target, lines = 40) {
  const text = await tmux(["capture-pane", "-p", "-J", "-t", target]);
  const all = text.replace(/\s+$/, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  return all.slice(-lines).join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
}

async function leaveCopyMode(target) {
  const inMode = (await tmux(["display-message", "-p", "-t", target, "#{pane_in_mode}"])).trim() === "1";
  if (inMode) await tmux(["send-keys", "-t", target, "-X", "cancel"]);
}

async function typeText(thread, text) {
  const target = paneTarget(thread);
  await leaveCopyMode(target);
  const buf = `tg-${thread}-${Date.now()}`;
  await tmux(["load-buffer", "-b", buf, "-"], text);
  await tmux(["paste-buffer", "-p", "-d", "-b", buf, "-t", target]);
  await sleep(200);
  await tmux(["send-keys", "-t", target, "Enter"]);
}

async function sendKeys(thread, keys) {
  const target = paneTarget(thread);
  await tmux(["send-keys", "-t", target, ...keys]);
}

// --- сессии claude ---

const UNSET_VARS = "CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_SESSION_ID CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_EXECPATH CLAUDE_PID CLAUDE_EFFORT AI_AGENT TMUX TMUX_PANE";

async function stopSession(thread) {
  const t = topic(thread);
  t.running = false;
  saveState();
  const r = rt(thread);
  r.busySince = 0;
  // Подключённую через /attach сессию бот не создавал и не убивает, только отвязывает.
  if (t.attached) {
    for (const k of ["attached", "tmux", "pane", "pid"]) delete t[k];
    saveState();
    return;
  }
  if (await hasSession(sessionName(thread))) await tmux(["kill-session", "-t", `=${sessionName(thread)}`]);
}

// mode: { resume: id } | { continue: true } | {} (новый разговор)
async function startSession(thread, mode = {}) {
  const t = topic(thread);
  if (!fs.existsSync(t.cwd) || !fs.statSync(t.cwd).isDirectory()) throw new Error(`папки ${t.cwd} нет`);
  await stopSession(thread);
  let flag;
  if (mode.resume) flag = `--resume ${shq(mode.resume)}`;
  else if (mode.continue) flag = "--continue";
  else { t.claudeSession = crypto.randomUUID(); flag = `--session-id ${t.claudeSession}`; }
  const inner = `unset ${UNSET_VARS}; export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1; cd ${shq(t.cwd)} && ${t.launch} --plugin-dir ${shq(PLUGIN_DIR)} ${flag}`;
  const name = sessionName(thread);
  await tmux(["new-session", "-d", "-s", name, "-x", TMUX_WIDTH, "-y", TMUX_HEIGHT, "-c", t.cwd,
    "-e", `TGCC_TOPIC=${thread}`, "-e", `TGCC_EVENTS=${EVENTS_PATH}`, SHELL, "-ilc", inner]);
  t.running = true;
  t.transcript = null;
  saveState();
  const r = rt(thread);
  r.ready = false;
  clearTimeout(r.readyWaiter);
  // Нет SessionStart — значит claude ждёт ответа на экране (доверие к папке, выбор и т.п.).
  r.readyWaiter = setTimeout(() => { if (!r.ready && topic(thread).running) sendScreen(thread, "Claude ещё не запустился, на экране:"); }, 8000);
}

function deliverInput(thread, text) {
  const r = rt(thread);
  if (!r.ready) { r.pending.push(text); return; }
  typeText(thread, text).catch((e) => say(thread, `⚠️ ${esc(e.message)}`));
}

// Длинный текст Telegram режет на несколько сообщений: склеиваем то, что пришло подряд.
function queueInput(thread, text) {
  const r = rt(thread);
  r.inputBuf.push(text);
  clearTimeout(r.inputTimer);
  r.inputTimer = setTimeout(async () => {
    const joined = r.inputBuf.join("\n");
    r.inputBuf = [];
    const t = topic(thread);
    if (!t.running || !(await hasSession(sessionName(thread)))) {
      try {
        await startSession(thread, t.claudeSession && t.transcript ? { resume: t.claudeSession } : {});
        await say(thread, `▶️ Запускаю claude в <code>${esc(shortHome(t.cwd))}</code>`);
      } catch (e) {
        return say(thread, `⚠️ ${esc(e.message)}`);
      }
    }
    deliverInput(thread, joined);
  }, 700);
}

// --- экран и кнопки ---

function screenKeyboard(thread, screen) {
  const rows = [];
  const options = [];
  for (const line of screen.split("\n").slice(-25)) {
    const m = line.match(/^\s*(?:[❯›>]\s*)?(\d)\.\s+(.+?)\s*$/);
    if (m && !options.some((o) => o.n === m[1])) options.push({ n: m[1], label: m[2] });
  }
  for (const o of options) {
    const label = `${o.n}. ${o.label.replace(/\s{2,}/g, " · ")}`;
    rows.push([{ text: label.length > 40 ? label.slice(0, 39) + "…" : label, callback_data: `k:${thread}:${o.n}` }]);
  }
  rows.push([
    { text: "↑", callback_data: `k:${thread}:Up` },
    { text: "↓", callback_data: `k:${thread}:Down` },
    { text: "⏎", callback_data: `k:${thread}:Enter` },
    { text: "Esc", callback_data: `k:${thread}:Escape` },
    { text: "🔄", callback_data: `s:${thread}` },
  ]);
  const link = panelLink(sessionName(thread));
  if (link) rows.push([{ text: "🖥 Терминал", url: link }]);
  return { inline_keyboard: rows };
}

function screenHtml(screen, title) {
  const body = screen.length > 3500 ? screen.slice(-3500) : screen;
  return `${title ? esc(title) + "\n" : ""}<pre>${esc(body || "(пусто)")}</pre>`;
}

async function sendScreen(thread, title) {
  const name = sessionName(thread);
  if (!(await hasSession(name))) return say(thread, "Сессии нет. Напиши что-нибудь или /open, чтобы запустить claude.");
  const screen = await capture(paneTarget(thread));
  return say(thread, screenHtml(screen, title), { reply_markup: screenKeyboard(thread, screen) });
}

async function refreshScreen(thread, message) {
  const name = sessionName(thread);
  if (!(await hasSession(name))) return;
  const screen = await capture(paneTarget(thread));
  await api("editMessageText", {
    chat_id: CHAT_ID, message_id: message.message_id, text: screenHtml(screen), parse_mode: "HTML",
    reply_markup: screenKeyboard(thread, screen),
  }).catch((e) => { if (!/not modified/.test(e.message)) console.error(`[screen] ${e.message}`); });
}

// --- транскрипт → сообщения ---

function toolLine(block) {
  const i = block.input || {};
  const arg = i.command ?? i.file_path ?? i.notebook_path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.skill ?? "";
  const first = String(arg).split("\n")[0];
  const short = first.length > 160 ? first.slice(0, 159) + "…" : first;
  return `🔧 <b>${esc(block.name)}</b>${short ? " " + `<code>${esc(short)}</code>` : ""}`;
}

const SILENT_TOOLS = new Set(["AskUserQuestion", "TodoWrite", "TaskCreate", "TaskUpdate"]);

function readTranscript(thread) {
  const t = topic(thread);
  if (!t.transcript || !fs.existsSync(t.transcript)) return;
  const size = fs.statSync(t.transcript).size;
  if (t.pos === undefined || t.pos > size) t.pos = size;
  if (size === t.pos) return;
  const fd = fs.openSync(t.transcript, "r");
  const buf = Buffer.alloc(size - t.pos);
  fs.readSync(fd, buf, 0, buf.length, t.pos);
  fs.closeSync(fd);
  const text = buf.toString("utf8");
  const end = text.lastIndexOf("\n");
  if (end < 0) return;
  t.pos += Buffer.byteLength(text.slice(0, end + 1));
  saveState();
  const r = rt(thread);
  for (const line of text.slice(0, end).split("\n")) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec.type !== "assistant" || rec.isSidechain || !Array.isArray(rec.message?.content)) continue;
    for (const b of rec.message.content) {
      if (b.type === "text" && b.text?.trim()) r.outbox.push({ md: b.text });
      else if (b.type === "tool_use" && t.verbose && !SILENT_TOOLS.has(b.name)) r.outbox.push({ html: toolLine(b) });
    }
  }
}

// Склеивает накопленное в сообщения до 4000 символов: строки инструментов — подряд, текст — по кускам.
async function flushOutbox(thread) {
  const r = rt(thread);
  if (r.flushing || !r.outbox.length) return;
  r.flushing = true;
  const items = r.outbox.splice(0);
  const parts = [];
  for (const it of items) {
    if (it.html) parts.push({ html: it.html, tool: true });
    else for (const chunk of chunkMd(it.md)) parts.push({ html: mdToHtml(chunk) });
  }
  const messages = [];
  let cur = "";
  let prevTool = false;
  for (const p of parts) {
    const sep = cur ? (p.tool && prevTool ? "\n" : "\n\n") : "";
    if (cur && cur.length + sep.length + p.html.length > 4000) { messages.push(cur); cur = ""; }
    cur += (cur ? sep : "") + p.html;
    prevTool = !!p.tool;
  }
  if (cur) messages.push(cur);
  try {
    for (const m of messages) await say(thread, m);
  } finally {
    r.flushing = false;
  }
}

// --- события хуков ---

let eventsPos = 0;
let eventsPartial = "";

function readEvents() {
  if (!fs.existsSync(EVENTS_PATH)) return;
  const size = fs.statSync(EVENTS_PATH).size;
  if (size < eventsPos) eventsPos = 0;
  if (size === eventsPos) return;
  const fd = fs.openSync(EVENTS_PATH, "r");
  const buf = Buffer.alloc(size - eventsPos);
  fs.readSync(fd, buf, 0, buf.length, eventsPos);
  fs.closeSync(fd);
  eventsPos = size;
  const text = eventsPartial + buf.toString("utf8");
  const lines = text.split("\n");
  eventsPartial = lines.pop();
  for (const line of lines) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    try { onEvent(line.slice(0, tab), JSON.parse(line.slice(tab + 1))); }
    catch (e) { console.error(`[event] ${e.message}`); }
  }
}

function onEvent(thread, ev) {
  if (!state.topics[thread]) return;
  const t = topic(thread);
  const r = rt(thread);
  if (ev.transcript_path && ev.transcript_path !== t.transcript) {
    t.transcript = ev.transcript_path;
    t.pos = fs.existsSync(t.transcript) ? fs.statSync(t.transcript).size : 0;
  }
  if (ev.session_id) t.claudeSession = ev.session_id;
  saveState();
  switch (ev.hook_event_name) {
    case "SessionStart": {
      clearTimeout(r.readyWaiter);
      const firstStart = !r.ready;
      r.ready = true;
      if (firstStart) {
        const link = panelLink(sessionName(thread));
        say(thread, `✅ claude готов · <code>${esc(shortHome(ev.cwd || t.cwd))}</code> · <code>${esc(ev.session_id || "")}</code>`,
          link ? { reply_markup: { inline_keyboard: [[{ text: "🖥 Терминал", url: link }]] } } : {});
      }
      const pending = r.pending.splice(0);
      if (pending.length) setTimeout(() => deliverInput(thread, pending.join("\n")), 800);
      break;
    }
    case "UserPromptSubmit":
      r.busySince = Date.now();
      api("sendChatAction", { chat_id: CHAT_ID, message_thread_id: Number(thread), action: "typing" }).catch(() => {});
      break;
    case "Stop":
      r.busySince = 0;
      readTranscript(thread);
      break;
    case "Notification":
      if (ev.notification_type === "idle_prompt") break;
      readTranscript(thread);
      setTimeout(() => flushOutbox(thread).then(() => sendScreen(thread, ev.message || "Claude ждёт ответа")), 400);
      break;
  }
}

// --- список разговоров для /resume ---

function readSlice(file, start, length) {
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, start);
  fs.closeSync(fd);
  return buf.subarray(0, n).toString("utf8");
}

function sessionMeta(file) {
  const size = fs.statSync(file).size;
  const meta = { id: path.basename(file, ".jsonl"), file, mtime: fs.statSync(file).mtimeMs, cwd: null, title: null };
  const scan = (text) => {
    let custom = null, ai = null, prompt = null;
    for (const line of text.split("\n")) {
      if (!line.startsWith("{")) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (!meta.cwd && rec.cwd) meta.cwd = rec.cwd;
      if (rec.type === "custom-title" && rec.customTitle) custom = rec.customTitle;
      if (rec.type === "ai-title" && rec.aiTitle) ai = rec.aiTitle;
      if (rec.type === "last-prompt" && rec.lastPrompt) prompt = rec.lastPrompt;
    }
    return custom || ai || prompt;
  };
  scan(readSlice(file, 0, Math.min(size, 256 * 1024)));
  meta.title = scan(readSlice(file, Math.max(0, size - 512 * 1024), Math.min(size, 512 * 1024))) || meta.title;
  return meta;
}

function recentSessions({ cwd = null, limit = 10 } = {}) {
  const files = [];
  for (const dir of fs.readdirSync(PROJECTS_DIR)) {
    const full = path.join(PROJECTS_DIR, dir);
    let entries;
    try { entries = fs.readdirSync(full); } catch { continue; }
    for (const f of entries) {
      if (!f.endsWith(".jsonl")) continue;
      const file = path.join(full, f);
      try { files.push({ file, mtime: fs.statSync(file).mtimeMs }); } catch {}
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const { file } of files.slice(0, 400)) {
    const m = sessionMeta(file);
    if (!m.title || !m.cwd) continue;
    if (cwd && m.cwd !== cwd) continue;
    out.push(m);
    if (out.length >= limit) break;
  }
  return out;
}

function findSession(id) {
  for (const dir of fs.readdirSync(PROJECTS_DIR)) {
    const file = path.join(PROJECTS_DIR, dir, `${id}.jsonl`);
    if (fs.existsSync(file)) return sessionMeta(file);
  }
  return null;
}

function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return `${m} мин`;
  if (m < 48 * 60) return `${Math.round(m / 60)} ч`;
  return `${Math.round(m / 1440)} дн`;
}

// --- выбор папки из WS_DIR: сверху те, где недавно работал claude ---

const WS_DIR = expandHome(ENV.WS_DIR || "~/ws");
const PICKER_PAGE = 12;
const pickers = new Map(); // message_id → { mode, thread, dirs }

function recentWsDirs() {
  const dirs = [];
  for (const name of fs.readdirSync(WS_DIR)) {
    if (name.startsWith(".")) continue;
    const full = path.join(WS_DIR, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) dirs.push({ name, full, enc: full.replace(/[^A-Za-z0-9]/g, "-"), last: st.mtimeMs });
  }
  // Папка проекта Claude — путь с заменой не-латиницы на «-»; подпапки и соседи с общим префиксом
  // достаются самой длинной подходящей папке из WS_DIR.
  const byLength = [...dirs].sort((a, b) => b.enc.length - a.enc.length);
  for (const proj of fs.readdirSync(PROJECTS_DIR)) {
    const d = byLength.find((x) => proj === x.enc || proj.startsWith(x.enc + "-"));
    if (!d) continue;
    let files;
    try { files = fs.readdirSync(path.join(PROJECTS_DIR, proj)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      try { d.last = Math.max(d.last, fs.statSync(path.join(PROJECTS_DIR, proj, f)).mtimeMs); } catch {}
    }
  }
  return dirs.sort((a, b) => b.last - a.last);
}

function pickerMarkup(p, page) {
  const slice = p.dirs.slice(page * PICKER_PAGE, (page + 1) * PICKER_PAGE);
  const rows = [];
  for (let i = 0; i < slice.length; i += 2) {
    rows.push(slice.slice(i, i + 2).map((d, j) => ({
      text: d.name.length > 24 ? d.name.slice(0, 23) + "…" : d.name,
      callback_data: `d:${page * PICKER_PAGE + i + j}`,
    })));
  }
  const nav = [];
  if (page > 0) nav.push({ text: "«", callback_data: `dp:${page - 1}` });
  nav.push({ text: "🏠 ~", callback_data: "d:home" });
  if ((page + 1) * PICKER_PAGE < p.dirs.length) nav.push({ text: "»", callback_data: `dp:${page + 1}` });
  rows.push(nav);
  return { inline_keyboard: rows };
}

async function sendDirPicker(thread, mode) {
  const p = { mode, thread, dirs: recentWsDirs() };
  const title = mode === "new" ? "Папка для новой темы:" : `Сейчас <code>${esc(shortHome(topic(thread).cwd))}</code>. Новая папка:`;
  const m = await sendHtml(thread, title, { reply_markup: pickerMarkup(p, 0) });
  pickers.set(m.message_id, p);
}

async function onDirPicked(q, value) {
  const p = pickers.get(q.message.message_id);
  if (!p) return "Список устарел, вызови команду ещё раз";
  if (value.startsWith("page:")) {
    await api("editMessageReplyMarkup", { chat_id: CHAT_ID, message_id: q.message.message_id, reply_markup: pickerMarkup(p, Number(value.slice(5))) });
    return null;
  }
  const dir = value === "home" ? { name: "~", full: os.homedir() } : p.dirs[Number(value)];
  if (!dir) return "Нет такой папки";
  pickers.delete(q.message.message_id);
  await api("editMessageText", { chat_id: CHAT_ID, message_id: q.message.message_id, text: `📂 <code>${esc(shortHome(dir.full))}</code>`, parse_mode: "HTML" }).catch(() => {});
  if (p.mode === "new") return openTopic(dir.name === "~" ? "home" : dir.name, dir.full, p.thread);
  const t = topic(p.thread);
  t.cwd = dir.full;
  t.claudeSession = null;
  t.transcript = null;
  saveState();
  await startSession(p.thread);
  await say(p.thread, `📂 <code>${esc(shortHome(dir.full))}</code>, claude перезапущен`);
  return null;
}

async function openTopic(name, cwd, fromThread) {
  const created = await api("createForumTopic", { chat_id: CHAT_ID, name: name.slice(0, 120) });
  const nt = String(created.message_thread_id);
  Object.assign(topic(nt), { cwd, launch: fromThread ? topic(fromThread).launch : DEFAULT_LAUNCH });
  saveState();
  await startSession(nt);
  await say(nt, `▶️ Запускаю claude в <code>${esc(shortHome(cwd))}</code>`);
  return null;
}

// --- /attach: живые claude в tmux из реестра ~/.claude/sessions/<pid>.json ---

const REGISTRY_DIR = path.join(os.homedir(), ".claude", "sessions");

function readRegistry(pid) {
  let s;
  try { s = JSON.parse(fs.readFileSync(path.join(REGISTRY_DIR, `${pid}.json`), "utf8")); } catch { return null; }
  try { process.kill(s.pid, 0); } catch { return null; }
  if (!s.tmux || !s.sessionId) return null;
  const [tmuxSession, rest = ""] = s.tmux.split(":");
  return { ...s, tmuxSession, pane: rest.split(".")[1] || null };
}

function liveClaudes() {
  const bound = new Set(Object.values(state.topics).filter((t) => t.running).map((t) => t.tmux));
  const out = [];
  for (const f of fs.readdirSync(REGISTRY_DIR)) {
    const m = f.match(/^(\d+)\.json$/);
    const s = m && readRegistry(m[1]);
    if (!s || bound.has(s.tmuxSession) || /^cc-\d+$/.test(s.tmuxSession)) continue;
    const meta = findSession(s.sessionId);
    out.push({ ...s, title: meta?.title || s.name || path.basename(s.cwd) });
  }
  return out;
}

async function sendAttachList(thread) {
  const list = liveClaudes();
  if (!list.length) return say(thread, "Живых claude в tmux, кроме сессий бота, нет.");
  const rows = list.map((s) => [{
    text: `${s.title.replace(/\s+/g, " ").slice(0, 36)} · ${s.tmuxSession} · ${s.status || "?"}`,
    callback_data: `a:${s.pid}`,
  }]);
  return say(thread, thread ? "Подключить к этой теме:" : "Подключить в новой теме:", { reply_markup: { inline_keyboard: rows } });
}

async function attachInto(thread, pid) {
  const s = readRegistry(pid);
  if (!s) throw new Error("эта сессия уже завершилась");
  const meta = findSession(s.sessionId);
  const title = meta?.title || s.name || path.basename(s.cwd);
  if (!thread) {
    const created = await api("createForumTopic", { chat_id: CHAT_ID, name: title.slice(0, 120) });
    thread = String(created.message_thread_id);
  }
  const t = topic(thread);
  if (t.running) await stopSession(thread);
  Object.assign(t, {
    attached: true, tmux: s.tmuxSession, pane: s.pane, pid: s.pid, cwd: s.cwd, running: true,
    claudeSession: s.sessionId, transcript: meta?.file ?? null, pos: meta ? fs.statSync(meta.file).size : 0,
  });
  saveState();
  rt(thread).ready = true;
  const link = panelLink(s.tmuxSession);
  await say(thread, `🔗 Подключено к tmux <code>${esc(s.tmuxSession)}</code>: «${esc(title.slice(0, 200))}» в <code>${esc(shortHome(s.cwd))}</code>. Сообщения отсюда уходят в эту сессию, /stop отвяжет тему, не останавливая claude.`,
    link ? { reply_markup: { inline_keyboard: [[{ text: "🖥 Терминал", url: link }]] } } : {});
}

async function resumeInto(thread, meta) {
  if (!thread) {
    const created = await api("createForumTopic", { chat_id: CHAT_ID, name: meta.title.slice(0, 120) });
    thread = String(created.message_thread_id);
  }
  const t = topic(thread);
  t.cwd = meta.cwd;
  t.claudeSession = meta.id;
  saveState();
  await startSession(thread, { resume: meta.id });
  await say(thread, `↩️ Продолжаю «${esc(meta.title.slice(0, 200))}» в <code>${esc(shortHome(meta.cwd))}</code>`);
}

// --- команды ---

const HELP = `<b>Claude Code через Telegram</b>
Каждая тема — отдельный claude в tmux. Текст в теме уходит в claude, ответы приходят сюда.

/new — новая тема: папка из ~/ws кнопками, или <code>/new имя [папка]</code>
/attach — подключить уже запущенный claude из tmux
/resume — продолжить прошлый разговор (в теме — по её папке, <code>/resume all</code> — все)
/open [папка] — запустить claude в этой теме
/cd [папка] — сменить папку темы, без аргумента — выбор кнопками (claude перезапустится)
/launch команда — чем запускать (claude, ki, claude --model opus)
/stop · /restart — остановить · перезапустить с тем же разговором
/screen — экран терминала с кнопками
/esc · /enter · /keys C-c — клавиши в терминал
/verbose — показывать ли вызовы инструментов
/status · /term — состояние · ссылка на терминал

Прочие /команды (/clear, /compact, /model, /effort, /context, /cost…) уходят в claude как есть.`;

const BOT_COMMANDS = [
  ["new", "Новая тема с claude, выбор папки"],
  ["resume", "Продолжить прошлый разговор"],
  ["attach", "Подключить запущенный claude из tmux"],
  ["open", "Запустить claude в этой теме"],
  ["cd", "Сменить папку темы"],
  ["launch", "Команда запуска: claude, ki…"],
  ["stop", "Остановить claude"],
  ["restart", "Перезапустить с тем же разговором"],
  ["screen", "Экран терминала"],
  ["esc", "Esc — прервать claude"],
  ["enter", "Enter"],
  ["keys", "Клавиши tmux: /keys C-c"],
  ["verbose", "Показывать вызовы инструментов"],
  ["status", "Состояние темы"],
  ["term", "Ссылка на веб-терминал"],
  ["clear", "claude: /clear"],
  ["compact", "claude: /compact"],
  ["model", "claude: /model"],
  ["effort", "claude: /effort"],
  ["context", "claude: /context"],
  ["cost", "claude: /cost"],
  ["help", "Справка"],
];

function needThread(thread) {
  if (thread) return true;
  say(null, "Эта команда работает внутри темы. Создать тему: /new имя [папка]");
  return false;
}

async function onCommand(thread, cmd, args, msg) {
  const t = thread ? topic(thread) : null;
  switch (cmd) {
    case "start":
    case "help":
      return say(thread, HELP);

    case "new": {
      if (!args) return sendDirPicker(thread, "new");
      let [name, ...rest] = args.split(/\s+/).filter(Boolean);
      let dir = rest.join(" ");
      if (!dir && /^[~/]/.test(name)) { dir = name; name = path.basename(expandHome(dir)); }
      else if (!dir && fs.existsSync(path.join(WS_DIR, name))) dir = path.join(WS_DIR, name);
      const cwd = expandHome(dir || (t?.cwd ?? DEFAULT_CWD));
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return say(thread, `⚠️ Папки <code>${esc(cwd)}</code> нет`);
      return openTopic(name, cwd, thread);
    }

    case "open": {
      if (!needThread(thread)) return;
      if (args) {
        const cwd = expandHome(args);
        if (!fs.existsSync(cwd)) return say(thread, `⚠️ Папки <code>${esc(cwd)}</code> нет`);
        t.cwd = cwd;
      }
      await startSession(thread);
      return say(thread, `▶️ Запускаю claude в <code>${esc(shortHome(t.cwd))}</code>`);
    }

    case "cd": {
      if (!needThread(thread)) return;
      if (!args) return sendDirPicker(thread, "cd");
      const cwd = path.resolve(t.cwd, expandHome(args));
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return say(thread, `⚠️ Папки <code>${esc(cwd)}</code> нет`);
      t.cwd = cwd;
      t.claudeSession = null;
      t.transcript = null;
      saveState();
      await startSession(thread);
      return say(thread, `📂 <code>${esc(shortHome(cwd))}</code>, claude перезапущен`);
    }

    case "launch": {
      if (!needThread(thread)) return;
      if (!args) return say(thread, `Запуск: <code>${esc(t.launch)}</code>`);
      t.launch = args;
      saveState();
      return say(thread, `Запуск: <code>${esc(args)}</code>. Применится при следующем старте (/restart).`);
    }

    case "stop": {
      if (!needThread(thread)) return;
      const wasAttached = t.attached;
      await stopSession(thread);
      return say(thread, wasAttached ? "🔌 Тема отвязана, claude в tmux продолжает работать" : "⏹ claude остановлен");
    }

    case "attach":
      return sendAttachList(thread);

    case "restart":
      if (!needThread(thread)) return;
      await startSession(thread, t.claudeSession && t.transcript ? { resume: t.claudeSession } : {});
      return say(thread, "🔁 Перезапускаю claude");

    case "resume": {
      if (args && args !== "all") {
        const meta = findSession(args);
        if (!meta) return say(thread, "⚠️ Разговор не найден");
        return resumeInto(thread, meta);
      }
      const list = recentSessions({ cwd: thread && args !== "all" ? t.cwd : null });
      if (!list.length) return say(thread, "Разговоров не нашёл" + (thread ? `в <code>${esc(shortHome(t.cwd))}</code>. Все: /resume all` : ""));
      const rows = list.map((m) => [{
        text: `${m.title.replace(/\s+/g, " ").slice(0, 44)} · ${ago(m.mtime)}${thread && args !== "all" ? "" : " · " + path.basename(m.cwd)}`,
        callback_data: `r:${m.id}`,
      }]);
      return say(thread, thread ? "Продолжить в этой теме:" : "Продолжить в новой теме:", { reply_markup: { inline_keyboard: rows } });
    }

    case "screen":
      if (!needThread(thread)) return;
      return sendScreen(thread);

    case "esc":
    case "enter":
    case "tab":
    case "keys": {
      if (!needThread(thread)) return;
      const keys = cmd === "keys" ? args.split(/\s+/).filter(Boolean) : [{ esc: "Escape", enter: "Enter", tab: "Tab" }[cmd]];
      if (!keys.length) return say(thread, "Например: <code>/keys C-c</code>, <code>/keys Down Enter</code>, <code>/keys S-Tab</code>");
      await sendKeys(thread, keys);
      await sleep(700);
      return sendScreen(thread);
    }

    case "verbose":
      if (!needThread(thread)) return;
      t.verbose = !t.verbose;
      saveState();
      return say(thread, t.verbose ? "🔧 Вызовы инструментов показываю" : "🔇 Только текст ответов");

    case "status": {
      if (!needThread(thread)) return;
      const alive = await hasSession(sessionName(thread));
      return say(thread, [
        `Папка: <code>${esc(shortHome(t.cwd))}</code>`,
        `Запуск: <code>${esc(t.launch)}</code>`,
        `tmux: <code>${esc(sessionName(thread))}</code> ${alive ? "работает" : "нет"}${t.attached ? " (подключена через /attach)" : ""}`,
        `Разговор: <code>${esc(t.claudeSession || "—")}</code>`,
        `Сейчас: ${rt(thread).busySince ? "отвечает" : "ждёт"}`,
      ].join("\n"));
    }

    case "term": {
      const link = panelLink(thread ? sessionName(thread) : "");
      return say(thread, link ? `<a href="${esc(link)}">Веб-терминал</a>` : "config.json панели не найден");
    }

    default: {
      if (!needThread(thread)) return;
      queueInput(thread, `/${cmd}${args ? " " + args : ""}`);
      setTimeout(() => { if (!rt(thread).busySince) sendScreen(thread).catch(() => {}); }, 2500);
    }
  }
}

// --- входящие ---

async function downloadAttachment(thread, msg) {
  const doc = msg.document || msg.video || msg.audio || msg.voice || msg.animation || (msg.photo && msg.photo[msg.photo.length - 1]);
  if (!doc) return null;
  const file = await api("getFile", { file_id: doc.file_id });
  const res = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${file.file_path}`);
  if (!res.ok) throw new Error(`download ${res.status}`);
  const dir = path.join(UPLOADS_DIR, String(thread));
  fs.mkdirSync(dir, { recursive: true });
  const name = (doc.file_name || path.basename(file.file_path)).replace(/[/\\]/g, "_");
  const dest = path.join(dir, `${Date.now()}-${name}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

async function onMessage(msg) {
  if (msg.chat.id !== CHAT_ID) {
    if (msg.chat.type === "private" && ALLOWED.has(msg.from?.id)) {
      await api("sendMessage", { chat_id: msg.chat.id, text: "Я работаю в группе «Claude Laptop»: там каждая тема — отдельная сессия." });
    }
    return;
  }
  if (!ALLOWED.has(msg.from?.id)) return;
  let thread = msg.is_topic_message ? String(msg.message_thread_id) : null;
  const text = msg.text ?? msg.caption ?? "";

  const cmd = msg.text?.match(/^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (cmd) return onCommand(thread, cmd[1].toLowerCase(), (cmd[2] || "").trim(), msg);

  let attachment = null;
  try { attachment = await downloadAttachment(thread ?? "general", msg); }
  catch (e) { return say(thread, `⚠️ Не скачал файл: ${esc(e.message)}`); }
  if (!text && !attachment) return;

  // Сообщение в General — новая тема с claude в папке по умолчанию.
  if (!thread) {
    const created = await api("createForumTopic", { chat_id: CHAT_ID, name: (text || "файл").replace(/\s+/g, " ").slice(0, 60) });
    thread = String(created.message_thread_id);
    topic(thread);
  }
  queueInput(thread, attachment ? `${text}\n\n${attachment}`.trim() : text);
}

async function onCallback(q) {
  if (!ALLOWED.has(q.from.id)) return api("answerCallbackQuery", { callback_query_id: q.id });
  const [kind, a, b] = q.data.split(":");
  const answer = (text) => api("answerCallbackQuery", { callback_query_id: q.id, text }).catch(() => {});
  try {
    if (kind === "k") {
      await sendKeys(a, [b]);
      await answer(b);
      await sleep(800);
      return refreshScreen(a, q.message);
    }
    if (kind === "s") {
      await answer();
      return refreshScreen(a, q.message);
    }
    if (kind === "d" || kind === "dp") {
      const err = await onDirPicked(q, kind === "dp" ? `page:${a}` : a);
      return answer(err || undefined);
    }
    if (kind === "a") {
      await answer("Подключаю");
      const thread = q.message.is_topic_message ? String(q.message.message_thread_id) : null;
      return attachInto(thread, a);
    }
    if (kind === "r") {
      const meta = findSession(a);
      if (!meta) return answer("Разговор не найден");
      await answer("Запускаю");
      const thread = q.message.is_topic_message ? String(q.message.message_thread_id) : null;
      return resumeInto(thread, meta);
    }
    await answer();
  } catch (e) {
    await answer(e.message.slice(0, 190));
  }
}

// --- циклы ---

async function pollUpdates() {
  for (;;) {
    let updates;
    try {
      updates = await api("getUpdates", { offset: state.offset, timeout: 50, allowed_updates: ["message", "callback_query"] });
    } catch (e) {
      console.error(`[poll] ${e.message}`);
      await sleep(3000);
      continue;
    }
    for (const u of updates) {
      state.offset = u.update_id + 1;
      saveState();
      try {
        if (u.message) await onMessage(u.message);
        else if (u.callback_query) await onCallback(u.callback_query);
      } catch (e) {
        console.error(`[update] ${e.stack}`);
        const m = u.message || u.callback_query?.message;
        if (m) say(m.is_topic_message ? String(m.message_thread_id) : null, `⚠️ ${esc(e.message)}`);
      }
    }
  }
}

function tick() {
  try { readEvents(); } catch (e) { console.error(`[events] ${e.message}`); }
  for (const thread of Object.keys(state.topics)) {
    try { readTranscript(thread); } catch (e) { console.error(`[transcript ${thread}] ${e.message}`); }
    flushOutbox(thread).catch((e) => console.error(`[outbox] ${e.message}`));
  }
}

async function watchSessions() {
  for (const [thread, t] of Object.entries(state.topics)) {
    if (!t.running) continue;
    const r = rt(thread);
    // У подключённой сессии нет хуков бота: статус и смену разговора (/clear) берём из реестра claude.
    if (t.attached) {
      const s = readRegistry(t.pid);
      if (s) {
        if (s.sessionId !== t.claudeSession) {
          const meta = findSession(s.sessionId);
          Object.assign(t, { claudeSession: s.sessionId, transcript: meta?.file ?? null, pos: meta ? fs.statSync(meta.file).size : 0 });
          saveState();
        }
        if (s.status === "busy") api("sendChatAction", { chat_id: CHAT_ID, message_thread_id: Number(thread), action: "typing" }).catch(() => {});
        continue;
      }
      // Реестр мог читаться в момент перезаписи: отвязываем, только если процесса нет.
      try { process.kill(t.pid, 0); continue; } catch {}
      readTranscript(thread);
      await flushOutbox(thread);
      await stopSession(thread);
      say(thread, "⏹ Подключённый claude завершился. Напиши что-нибудь — продолжу этот разговор в новой сессии.");
      continue;
    }
    if (await hasSession(sessionName(thread))) {
      if (r.busySince && Date.now() - r.busySince < 30 * 60_000) {
        api("sendChatAction", { chat_id: CHAT_ID, message_thread_id: Number(thread), action: "typing" }).catch(() => {});
      }
      continue;
    }
    t.running = false;
    r.busySince = 0;
    r.ready = false;
    saveState();
    readTranscript(thread);
    await flushOutbox(thread);
    say(thread, "⏹ claude завершился. Напиши что-нибудь — продолжу этот разговор.");
  }
}

fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
if (fs.existsSync(EVENTS_PATH)) eventsPos = fs.statSync(EVENTS_PATH).size;
// Сессии, пережившие перезапуск бота: SessionStart уже был, ввод можно слать сразу.
for (const [thread, t] of Object.entries(state.topics)) {
  if (t.running && (await hasSession(sessionName(thread)))) rt(thread).ready = true;
}
await api("setMyCommands", { commands: BOT_COMMANDS.map(([command, description]) => ({ command, description })), scope: { type: "chat", chat_id: CHAT_ID } })
  .catch((e) => console.error(`[commands] ${e.message}`));
setInterval(tick, 1000);
setInterval(() => watchSessions().catch((e) => console.error(`[watch] ${e.message}`)), 4500);
console.error(`term-bot: chat ${CHAT_ID}, ${Object.keys(state.topics).length} тем`);
pollUpdates();
