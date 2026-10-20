// HTML-подмножество Telegram и перевод в него markdown ответов claude.

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const code = (s: string) => `<code>${esc(s)}</code>`;

export const stripHtml = (html: string) =>
  html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function inlineMd(text: string): string {
  const codes: string[] = [];
  let s = text.replace(/`([^`\n]+)`/g, (_, c: string) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s);
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t: string, u: string) => `<a href="${u.replace(/"/g, "&quot;")}">${t}</a>`);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  s = s.replace(/^(#{1,6})\s+(.+)$/gm, "<b>$2</b>");
  s = s.replace(/^(\s*)[-*]\s+/gm, "$1• ");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => code(codes[Number(i)]));
}

// Блоки кода и таблицы идут в <pre>, остальное — инлайн-разметкой.
export function mdToHtml(md: string): string {
  const out: string[] = [];
  let prose: string[] = [];
  let block: { fence: boolean; lang: string; lines: string[] } | null = null;
  const flushProse = () => {
    if (prose.length) out.push(inlineMd(prose.join("\n")));
    prose = [];
  };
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
    if (fence) {
      flushProse();
      flushBlock();
      block = { fence: true, lang: fence[1], lines: [] };
      continue;
    }
    if (/^\s*\|/.test(line)) {
      if (!block) {
        flushProse();
        block = { fence: false, lang: "", lines: [] };
      }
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
export function chunkMd(md: string, limit = 3000): string[] {
  const chunks: string[] = [];
  let cur: string[] = [];
  let len = 0;
  let fence: string | null = null;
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
  if (cur.length && !(cur.length === 1 && fence !== null && cur[0].startsWith("```"))) chunks.push(cur.join("\n"));
  return chunks.filter((c) => c.trim());
}
