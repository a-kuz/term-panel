// Секретный префикс веб-панели в config.json: доступ к панели — только по ссылке с ним.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PUBLIC_HOST, ROOT } from "../config.ts";

const CONFIG_PATH = path.join(ROOT, "config.json");

interface PanelConfig {
  prefix: string;
}

// nanoid: 21 символ из алфавита A-Za-z0-9_-
function nanoid(size = 21): string {
  const alphabet = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";
  const bytes = crypto.randomBytes(size);
  let id = "";
  for (let i = 0; i < size; i++) id += alphabet[bytes[i] & 63];
  return id;
}

function saveConfig(cfg: PanelConfig): void {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
}

export function loadPanelConfig(): PanelConfig {
  if (!fs.existsSync(CONFIG_PATH)) saveConfig({ prefix: nanoid() });
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) as Partial<PanelConfig>;
  if (!cfg.prefix) {
    cfg.prefix = nanoid();
    saveConfig(cfg as PanelConfig);
  }
  return cfg as PanelConfig;
}

export function rotatePrefix(): PanelConfig {
  const cfg = { ...loadPanelConfig(), prefix: nanoid() };
  saveConfig(cfg);
  return cfg;
}

export const panelUrl = (prefix: string) => `https://${PUBLIC_HOST}/${prefix}/`;

// Ссылка на терминал tmux-сессии в панели; null, если панель не настроена.
export function panelLink(session: string): string | null {
  try {
    const { prefix } = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) as PanelConfig;
    return `${panelUrl(prefix)}#${encodeURIComponent(session)}`;
  } catch {
    return null;
  }
}
