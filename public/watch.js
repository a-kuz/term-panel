"use strict";
// Раздел «Мониторинг чатов». el, $, request и toast — из admin.js.
const watchModal = $("watch-modal");
const KINDS = { user: "личка", bot: "бот", group: "группа", channel: "канал" };
const MODES = { all: "все сообщения", mentions: "только обращения" };
const OWNS = { context: "мои — контекст", wake: "мои — как чужие", skip: "без моих" };
const SHORT_MODES = { all: "все", mentions: "обращения" };
const SHORT_OWNS = { context: "контекст", wake: "как чужие", skip: "без моих" };
let watchState, editing, picked, dialogList;

const groupOf = id => watchState.groups.find(g => g.targets.some(t => t.id === id));
const targetOf = id => groupOf(id)?.targets.find(t => t.id === id);
const targetName = id => groupOf(id) ? groupOf(id).title + " → " + targetOf(id).title : id;
const setting = (rule, name) => rule[name] ?? watchState.defaults[name];

function when(at) {
  const d = new Date(at);
  const time = d.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString("ru", { day: "numeric", month: "short" }) + " " + time;
}

function feedRow(rule, chat) {
  const f = watchState.feeds.find(v => v.rule === rule.name && v.chat === chat.chat) || {};
  const row = el("div", "feed");
  const name = el("div", "", chat.label);
  name.append(el("small", "", MODES[chat.mode ?? setting(rule, "mode")] + " · " + OWNS[chat.own ?? setting(rule, "own")]));
  const info = el("div");
  info.append(f.delivered ? el("span", "", "Доставлено " + when(f.delivered.at) + " · " + f.delivered.text) : el("span", "", "Ещё ничего не доставлено"));
  if (f.waiting) info.append(el("small", "", "В очереди: " + f.waiting));
  if (f.problem) info.append(el("small", "bad", f.problem));
  row.append(name, info);
  return row;
}

function ruleCard(rule) {
  const root = el("article", "rule");
  const head = el("div", "row");
  const words = el("div", "words");
  words.append(el("span", "title", /^-?\d+_\d+$/.test(rule.name) ? targetOf(rule.target)?.title ?? rule.name : rule.name),
    el("div", "summary", "→ " + targetName(rule.target) + " · пауза " + setting(rule, "quiet") + " с, обращение " + setting(rule, "addressedQuiet") + " с"));
  const edit = el("button", "", "Изменить");
  edit.onclick = () => openRule(rule);
  head.append(words, edit);
  root.append(head, ...rule.chats.map(c => feedRow(rule, c)));
  if (!rule.chats.length) root.append(el("p", "hint", "Чатов нет"));
  return root;
}

function renderWatch(next) {
  watchState = next;
  $("watch").hidden = false;
  $("watch-error").hidden = !next.error;
  $("watch-error").textContent = next.error || "";
  $("watch-rules").replaceChildren(...next.rules.map(ruleCard));
}

async function loadWatch() {
  if (watchModal.open || document.hidden) return;
  try {
    const next = await request("watch");
    if (!watchModal.open) renderWatch(next);
  } catch (e) {
    if (!watchState) return;
    $("watch-error").textContent = e.message || "Ошибка связи";
    $("watch-error").hidden = false;
  }
}

function problem(text) {
  $("watch-problem").textContent = text;
  $("watch-problem").hidden = !text;
}

function fillTopics(id) {
  const g = watchState.groups.find(v => String(v.chat) === $("watch-group").value);
  const list = (g?.targets ?? []).map(t => new Option((t.running ? "" : "⏸ ") + t.title, t.id, false, t.id === id));
  if (id && !targetOf(id)) list.unshift(new Option(id, id, false, true));
  $("watch-topic").replaceChildren(...list);
}

const inherit = (names, value, onchange) => {
  const s = el("select");
  s.append(new Option("по правилу", ""), ...Object.entries(names).map(([k, v]) => new Option(v, k, false, k === value)));
  s.onchange = () => onchange(s.value || undefined);
  return s;
};

function renderPicked() {
  $("watch-chats").replaceChildren(...picked.map(c => {
    const row = el("div", "picked");
    const label = el("input");
    label.value = c.label;
    label.required = true;
    label.setAttribute("aria-label", "Метка чата");
    label.oninput = () => { c.label = label.value; };
    const mode = inherit(SHORT_MODES, c.mode, v => { c.mode = v; });
    mode.setAttribute("aria-label", "Какие сообщения");
    const own = inherit(SHORT_OWNS, c.own, v => { c.own = v; });
    own.setAttribute("aria-label", "Мои сообщения");
    const remove = el("button", "icon", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", "Убрать " + c.label);
    remove.onclick = () => { picked = picked.filter(v => v !== c); renderPicked(); renderFound(); };
    const d = dialogList?.find(v => v.id === c.chat);
    row.append(el("span", "", d ? d.name : String(c.chat)), label, mode, own, remove);
    return row;
  }));
}

function renderFound() {
  const box = $("watch-found");
  if (!dialogList) return box.replaceChildren(el("p", "hint", "Загружаю список чатов…"));
  const q = $("watch-search").value.trim().toLowerCase().replace(/^@/, "");
  const target = $("watch-group").value;
  const match = dialogList.filter(d => !picked.some(c => c.chat === d.id) && String(d.id) !== target
    && (!q || d.name.toLowerCase().includes(q) || d.username?.toLowerCase().includes(q)));
  box.replaceChildren(...match.slice(0, q ? 30 : 5).map(d => {
    const b = el("button", "choice", d.name);
    b.type = "button";
    b.append(el("small", "", (d.username ? "@" + d.username + " · " : "") + KINDS[d.kind] + " · " + d.id));
    b.onclick = () => {
      picked.push({ chat: d.id, label: d.name.trim().slice(0, 40) });
      $("watch-search").value = "";
      renderPicked();
      renderFound();
    };
    return b;
  }));
  if (!match.length) box.append(el("p", "hint", "Ничего не найдено"));
}

async function loadDialogs() {
  try {
    dialogList = await request("dialogs");
    renderPicked();
    renderFound();
  } catch (e) {
    $("watch-found").replaceChildren(el("p", "hint", e.message || "Ошибка связи"));
  }
}

function openRule(rule) {
  editing = rule;
  picked = structuredClone(rule?.chats ?? []);
  problem("");
  $("watch-title").textContent = rule ? "Изменить правило" : "Новое правило";
  $("watch-name-row").hidden = !!rule;
  $("watch-name").value = "";
  $("watch-search").value = "";
  $("watch-delete").hidden = !rule;
  const chat = rule?.target.split("_")[0];
  $("watch-group").replaceChildren(...watchState.groups.map(g => new Option(g.title, g.chat, false, String(g.chat) === chat)));
  if (chat && !watchState.groups.some(g => String(g.chat) === chat)) $("watch-group").add(new Option(chat, chat, false, true));
  fillTopics(rule?.target);
  for (const name of ["mode", "own", "quiet", "addressedQuiet", "cap"]) $("watch-" + name).value = setting(rule ?? {}, name);
  $("watch-words").value = setting(rule ?? {}, "words").join(", ");
  renderPicked();
  renderFound();
  watchModal.showModal();
  if (!dialogList) loadDialogs();
}

async function submitRule(body, done) {
  const buttons = [$("watch-save"), $("watch-delete")];
  buttons.forEach(b => { b.disabled = true; });
  problem("");
  try {
    renderWatch(await request("watch", body));
    watchModal.close();
    toast(done);
  } catch (e) {
    problem(e.message || "Ошибка связи");
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

$("watch-form").onsubmit = e => {
  e.preventDefault();
  if (!picked.length) return problem("Добавьте хотя бы один чат");
  const target = $("watch-topic").value;
  submitRule({ action: "save", before: editing ?? null, rule: {
    ...editing,
    name: editing?.name ?? ($("watch-name").value.trim() || targetOf(target)?.title || target),
    target,
    chats: picked,
    mode: $("watch-mode").value,
    own: $("watch-own").value,
    quiet: Number($("watch-quiet").value),
    addressedQuiet: Number($("watch-addressedQuiet").value),
    cap: Number($("watch-cap").value),
    words: $("watch-words").value.split(",").map(w => w.trim()).filter(Boolean),
  } }, "Правило сохранено");
};
$("watch-delete").onclick = () => {
  if (confirm("Удалить правило? Недоставленные сообщения этих чатов в разговор не придут.")) submitRule({ action: "delete", before: editing }, "Правило удалено");
};
$("watch-group").onchange = () => { fillTopics(); renderFound(); };
$("watch-search").oninput = renderFound;
$("watch-search").onkeydown = e => { if (e.key === "Enter") e.preventDefault(); };
$("watch-close").onclick = () => watchModal.close();
$("watch-add").onclick = () => openRule();
document.addEventListener("visibilitychange", loadWatch);
setInterval(loadWatch, 10000);
loadWatch();
