// Веб-панель tmux-сессий для телефона. Вне секретного префикса из config.json панели нет.
// node src/panel.ts link — ссылка на панель, new-link — новый префикс (старая ссылка перестаёт работать).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PANEL_PORT, ROOT } from "./config.ts";
import { GUIDE_PATH } from "./guide.ts";
import { errorMessage } from "./util.ts";
import { adminPath, adminUrl, handleAdmin } from "./panel/groups.ts";
import { handleApi, send } from "./panel/api.ts";
import { loadPanelConfig, panelUrl, rotatePrefix } from "./panel/config.ts";
import { proxyHttp, proxyUpgrade, startTtyd, stopTtyd } from "./panel/ttyd.ts";

const command = process.argv[2];
if (command === "admin-link") {
  console.log(adminUrl());
  process.exit(0);
}
if (command === "new-link" || command === "link") {
  const cfg = command === "new-link" ? rotatePrefix() : loadPanelConfig();
  console.log(panelUrl(cfg.prefix));
  process.exit(0);
}

const ADMIN = adminPath();
const BASE = `/${loadPanelConfig().prefix}`;

const STATIC: Record<string, [file: string, type: string, cache?: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
};
for (const style of ["Regular", "Bold", "Italic", "BoldItalic"]) {
  STATIC[`/fonts/MesloLGSNF-${style}.woff2`] = [`fonts/MesloLGSNF-${style}.woff2`, "font/woff2", "public, max-age=31536000, immutable"];
}

function serveStatic(res: http.ServerResponse, [file, type, cache = "no-cache"]: (typeof STATIC)[string]): void {
  res.writeHead(200, { "content-type": type, "cache-control": cache });
  res.end(fs.readFileSync(path.join(ROOT, "public", file)));
}

// Запросы, меняющие состояние, и WebSocket принимаются только со своей страницы.
function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return req.method === "GET";
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  try {
    if (url.pathname === ADMIN && req.method === "GET") return send(res, 308, "", { location: ADMIN + "/" });
    if (url.pathname.startsWith(ADMIN + "/")) {
      url.pathname = url.pathname.slice(ADMIN.length);
      if (!sameOrigin(req)) return send(res, 403, { error: "bad origin" });
      return await handleAdmin(req, res, url.pathname);
    }
    if (url.pathname === GUIDE_PATH && req.method === "GET") return serveStatic(res, ["rex.html", "text/html; charset=utf-8"]);
    // Любой другой путь вне префикса отвечает одинаковым 404.
    if (url.pathname === BASE && req.method === "GET") return send(res, 308, "", { location: `${BASE}/` });
    if (!url.pathname.startsWith(`${BASE}/`)) return send(res, 404, "not found");
    url.pathname = url.pathname.slice(BASE.length);
    if (req.method !== "GET" && !sameOrigin(req)) return send(res, 403, { error: "bad origin" });
    if (Object.hasOwn(STATIC, url.pathname) && req.method === "GET") return serveStatic(res, STATIC[url.pathname]);
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (url.pathname === "/tty" || url.pathname.startsWith("/tty/")) return proxyHttp(req, res);
    send(res, 404, "not found");
  } catch (e) {
    console.error(`[api] ${req.method} ${url.pathname}: ${errorMessage(e)}`);
    if (!res.headersSent) send(res, 500, { error: errorMessage(e) });
    else res.end();
  }
});

server.on("upgrade", (req, socket, head) => {
  if (!req.url?.startsWith(`${BASE}/tty/`) || !sameOrigin(req)) {
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    return;
  }
  proxyUpgrade(req, socket, head);
});

startTtyd(`${BASE}/tty`);
server.listen(PANEL_PORT, "127.0.0.1", () => console.error(`term-panel on http://127.0.0.1:${PANEL_PORT}${BASE}/`));

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    stopTtyd();
    process.exit(0);
  });
}
