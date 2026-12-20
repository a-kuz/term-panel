// Веб-страницы: инструкция для Rex и управление группами Telegram (закрытый адрес).
// node src/panel.ts admin-link — ссылка на управление группами.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PANEL_PORT, ROOT } from "./config.ts";
import { GUIDE_PATH } from "./guide.ts";
import { errorMessage } from "./util.ts";
import { adminPath, adminUrl, handleAdmin } from "./panel/groups.ts";
import { send } from "./panel/http.ts";

if (process.argv[2] === "admin-link") {
  console.log(adminUrl());
  process.exit(0);
}

const ADMIN = adminPath();

// Запросы, меняющие состояние, принимаются только со своей страницы.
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
    if (url.pathname === GUIDE_PATH && req.method === "GET") {
      return send(res, 200, fs.readFileSync(path.join(ROOT, "public", "rex.html"), "utf8"), { "content-type": "text/html; charset=utf-8" });
    }
    if (url.pathname === ADMIN && req.method === "GET") return send(res, 308, "", { location: ADMIN + "/" });
    if (url.pathname.startsWith(ADMIN + "/")) {
      url.pathname = url.pathname.slice(ADMIN.length);
      if (!sameOrigin(req)) return send(res, 403, { error: "bad origin" });
      return await handleAdmin(req, res, url.pathname);
    }
    send(res, 404, "not found");
  } catch (e) {
    console.error(`[panel] ${req.method} ${url.pathname.replace(ADMIN, "<admin>")}: ${errorMessage(e)}`);
    if (!res.headersSent) send(res, 500, { error: errorMessage(e) });
    else res.end();
  }
});

server.listen(PANEL_PORT, "127.0.0.1", () => console.error(`term-panel on http://127.0.0.1:${PANEL_PORT}`));
