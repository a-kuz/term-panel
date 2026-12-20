// Страница «Как открыть сессию в Rex». Название вкладки — после #, на сервер оно не уходит.
import { PUBLIC_HOST } from "./config.ts";

export const GUIDE_PATH = "/rex";

export const guideLink = (session: string) => `https://${PUBLIC_HOST}${GUIDE_PATH}${session ? "#" + encodeURIComponent(session) : ""}`;
