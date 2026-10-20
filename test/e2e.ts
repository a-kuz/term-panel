// Прогон панели в мобильном Chromium: секретная ссылка, создание сессии, живой терминал, масштаб, клавиши.
// PLAYWRIGHT=<путь к node_modules/playwright> ORIGIN=http://localhost:7682 node test/e2e.ts
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Playwright подключается по пути из окружения, без зависимости проекта, поэтому без типов.
type Any = any;

const ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT || "playwright");
const config = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
const ORIGIN = process.env.ORIGIN || "http://localhost:7682";
const BASE = `${ORIGIN}/${config.prefix}/`;
const TMUX = "/opt/homebrew/bin/tmux";
const name = `e2e-${Date.now().toString(36)}`;
const shots = path.join(ROOT, "test", "shots");
fs.mkdirSync(shots, { recursive: true });

function check(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`ok  ${msg}`);
}

// ttyd рисует на canvas, текст берётся из буфера xterm внутри iframe
async function terminalText(page: Any): Promise<string> {
  const frame = page.frames().find((f: Any) => f.url().includes("/tty/"));
  if (!frame) return "";
  return frame.evaluate(() => {
    const b = (globalThis as Any).term?.buffer?.active;
    if (!b) return "";
    const out = [];
    for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true));
    return out.join("\n");
  }).catch(() => "");
}

async function waitTerminal(page: Any, text: string, timeout = 15000): Promise<boolean> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if ((await terminalText(page)).includes(text)) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

for (const p of ["/", "/api/sessions", `/${config.prefix.slice(0, -1)}/`, "/tty/"]) {
  const res = await fetch(ORIGIN + p);
  check(res.status === 404, `${p} outside the secret prefix answers 404`);
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices["iPhone 13"], ignoreHTTPSErrors: true });
const page = await ctx.newPage();
try {
  await page.goto(BASE);
  await page.waitForSelector("#newForm", { state: "visible" });
  check(true, "secret link opens the session list");
  await page.screenshot({ path: path.join(shots, "list.png") });

  await page.fill("#newName", name);
  await page.fill("#newCwd", "~");
  await page.click("#newForm button[type=submit]");
  await page.waitForSelector("#term", { state: "visible" });
  check(true, "created session opens the terminal view");

  check(await waitTerminal(page, `[${name}`.slice(0, 9)), "live terminal is attached to the new session over websocket");

  const typeInSession = (cmd: string) => execFileSync(TMUX, ["send-keys", "-t", `=${name}:`, cmd, "Enter"]);
  const marker = `panel-${Date.now()}`;
  const reversed = marker.split("").reverse().join("");
  typeInSession(`echo ${marker} | rev`);
  check(await waitTerminal(page, reversed), "output of the session shows in the live terminal");

  const ttyFrame = () => page.frames().find((f: Any) => f.url().includes("/tty/"));
  const termState = (): Promise<{ font: number; cols: number }> => ttyFrame().evaluate(() => ({ font: (globalThis as Any).term.options.fontSize, cols: (globalThis as Any).term.cols }));
  const paneWidth = () => Number(execFileSync(TMUX, ["display-message", "-p", "-t", `=${name}:`, "#{window_width}"]).toString().trim());
  const before = await termState();
  check(before.font === 13 && (await page.textContent("#zoomValue")) === "13", `terminal starts at font 13 (${before.font}, ${before.cols} cols)`);
  await page.click("#zoomIn");
  await page.click("#zoomIn");
  await page.click("#zoomIn");
  await page.waitForTimeout(500);
  const bigger = await termState();
  check(bigger.font === 16 && bigger.cols < before.cols, `A+ x3 enlarges the font and fits fewer columns (${bigger.font}, ${bigger.cols} cols)`);
  check(paneWidth() === bigger.cols, `tmux window follows the new width (${paneWidth()})`);
  await page.click("#zoomOut");
  await page.waitForTimeout(300);
  check((await termState()).font === 15, "A− shrinks the font by one");

  const font = await ttyFrame().evaluate(() => ({ family: (globalThis as Any).term.options.fontFamily, loaded: (globalThis as Any).document.fonts.check('13px "MesloLGS NF"') }));
  check(font.family.includes("MesloLGS NF") && font.loaded, `terminal uses MesloLGS NF (${font.family}, loaded ${font.loaded})`);

  typeInSession("cat -v");
  await page.waitForTimeout(500);
  await page.click("#keys button:has-text('^B')");
  typeInSession("");
  check(await waitTerminal(page, "^B"), "^B button reaches the program as Ctrl-B");
  await Promise.all([page.waitForResponse((r: Any) => r.url().includes("/send")), page.click("#keys button:has-text('^C')")]);
  await page.waitForTimeout(500);
  const paneCommand = () => execFileSync(TMUX, ["display-message", "-p", "-t", `=${name}:`, "#{pane_current_command}"]).toString().trim();

  // прокрутка: история из 300 строк, свайп пальцем вниз листает её вверх
  typeInSession("seq 1 300");
  const historySize = () => Number(execFileSync(TMUX, ["display-message", "-p", "-t", `=${name}:`, "#{history_size}"]).toString().trim());
  for (let i = 0; i < 40 && historySize() < 250; i++) await page.waitForTimeout(250);
  check(historySize() >= 250, `tmux history holds the output (${historySize()} lines)`);
  const scrollState = () => execFileSync(TMUX, ["display-message", "-p", "-t", `=${name}:`, "#{pane_in_mode} #{scroll_position}"]).toString().trim().split(" ").map(Number);
  const cdp = await ctx.newCDPSession(page);
  const box = await page.locator("#frame").boundingBox();
  const x = box.x + box.width / 2;
  const swipe = async (fromY: number, toY: number) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: fromY }] });
    for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: fromY + ((toY - fromY) * i) / 10 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(1500);
  };
  await swipe(box.y + 100, box.y + box.height - 100);
  const [inMode, pos] = scrollState();
  check(inMode === 1 && pos >= 15, `swipe down scrolls tmux history up (in copy-mode ${inMode}, position ${pos})`);
  await swipe(box.y + box.height - 50, box.y + 50);
  await swipe(box.y + box.height - 50, box.y + 50);
  await swipe(box.y + box.height - 50, box.y + 50);
  const [inModeAfter] = scrollState();
  check(inModeAfter === 0, "swiping back to the bottom leaves copy-mode");
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(800);
  const [wheelMode, wheelPos] = scrollState();
  check(wheelMode === 1 && wheelPos >= 5, `mouse wheel scrolls history too (position ${wheelPos})`);
  execFileSync(TMUX, ["send-keys", "-t", `=${name}:`, "-X", "cancel"]);

  typeInSession("sleep 30");
  for (let i = 0; i < 40 && !/sleep$/.test(paneCommand()); i++) await page.waitForTimeout(250);
  check(/sleep$/.test(paneCommand()), `sleep is running (pane runs ${paneCommand()})`);
  await page.click("#keys button:has-text('^C')");
  await page.waitForTimeout(800);
  const pane = paneCommand();
  check(!/sleep$/.test(pane), `Ctrl-C button interrupts it (pane runs ${pane})`);

  await page.screenshot({ path: path.join(shots, "term.png") });

  await page.click("#screenBtn");
  await page.waitForSelector("#screen", { state: "visible" });
  check(/\n300\n/.test(await page.textContent("#screenText")), "screen text view holds the latest output");
  await page.click("#screenClose");

  await page.reload();
  await page.waitForSelector("#term", { state: "visible" });
  const reopened = await waitTerminal(page, `[${name}`.slice(0, 9));
  check(reopened, `reload reopens the session from the URL${reopened ? "" : `; frames: ${page.frames().map((f: Any) => f.url())}; tail: ${(await terminalText(page)).trim().split("\n").slice(-3).join(" | ")}`}`);
  await page.waitForTimeout(500);
  check((await termState()).font === 15, "chosen font size survives the reload");

  await page.click("#backBtn");
  await page.waitForSelector(`.session .name:text-is("${name}")`);
  page.once("dialog", (d: Any) => d.accept());
  await page.locator(".session", { has: page.locator(`.name:text-is("${name}")`) }).locator("button").click();
  await page.waitForSelector(`.session .name:text-is("${name}")`, { state: "detached" });
  check(true, "session is closed from the list");
} finally {
  try { execFileSync(TMUX, ["kill-session", "-t", `=${name}`], { stdio: "ignore" }); } catch {}
  await browser.close();
}
console.log("all checks passed");
