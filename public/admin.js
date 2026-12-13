"use strict";
const $ = id => document.getElementById(id);
const modal = $("modal");
let state, target, toastTimer, saving = false;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function request(path, data) {
  const res = await fetch(path, data ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  } : { cache: "no-store" });
  if (res.status === 404) throw new Error("Ссылка недействительна");
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "Запрос не выполнен");
  return result;
}

function toast(msg) {
  clearTimeout(toastTimer);
  $("toast").textContent = msg;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 2800);
}

async function action(fn) {
  if (saving) return;
  saving = true;
  $("problem").hidden = $("error").hidden = true;
  const active = [...document.querySelectorAll("button:not(:disabled), select:not(:disabled)")];
  active.forEach(b => b.disabled = true);
  try {
    await fn();
  } catch (e) {
    const box = $(modal.open ? "problem" : "error");
    box.textContent = e.message || "Ошибка связи";
    box.hidden = false;
    if (state) render(state);
    else $("subtitle").textContent = "Не удалось загрузить список";
  } finally {
    active.forEach(b => b.disabled = false);
    saving = false;
  }
}

function options(select, id) {
  select.replaceChildren(...state.profiles.map(p => new Option(p.name, p.id, false, p.id === id)));
}

function identity(g, summary) {
  const root = el("div", "identity");
  const badge = el("span", "avatar", Array.from(g.title)[0].toUpperCase());
  badge.dataset.id = g.profile || "";
  const words = el("div", "words");
  const name = el(g.chatId.toString().startsWith("-100") ? "a" : "span", "title", g.title);
  if (name.tagName === "A") {
    name.href = "https://t.me/c/" + String(g.chatId).slice(4) + "/1";
    name.target = "_blank";
    name.rel = "noreferrer";
  }
  words.append(name, summary);
  root.append(badge, words);
  return root;
}

function button(label, cls) {
  const b = el("button", cls);
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}

function card(g) {
  const root = el("article", "card");
  const summary = el("div", "summary");
  summary.append(el("span", g.enabled ? "on" : "off", g.enabled ? "Подключена" : "На паузе"),
    el("span", "", g.forum === false ? "· Общий чат" : "· Тем " + g.topics),
    el("span", "", "· Запущено " + g.running));
  root.append(identity(g, summary));
  const controls = el("div", "controls");
  const select = el("select");
  select.setAttribute("aria-label", "Профиль для " + g.title);
  options(select, g.profile);
  select.onchange = () => save(g, select.value, g.enabled);
  const pause = button((g.enabled ? "Приостановить " : "Включить ") + g.title, "switch");
  pause.setAttribute("role","switch");
  pause.setAttribute("aria-checked", String(g.enabled));
  pause.append(el("span"));
  pause.onclick = () => save(g, g.profile, !g.enabled);
  const remove = button("Отключить " + g.title, "icon");
  remove.textContent = "×";
  remove.onclick = () => {
    target = g;
    $("confirm-note").textContent = "Перестать обслуживать «" + g.title + "»? Группа, история и терминалы останутся. Её можно подключить снова.";
    show("confirm", "Отключить группу?");
  };
  controls.append(select, pause, remove);
  root.append(controls);
  return root;
}

function render(next) {
  state = next;
  $("bot").href = "https://t.me/" + state.bot;
  $("bot").querySelector("span").textContent = "@" + state.bot;
  $("invite").href = $("bot").href + "?startgroup=connect&admin=manage_topics";
  $("subtitle").textContent = "Подключено " + state.groups.filter(g => g.enabled).length + " из " + state.groups.length + " · Профилей " + state.profiles.length;
  $("add").disabled = false;
  $("empty").hidden = !!state.groups.length;
  $("groups").replaceChildren(...state.groups.map(card));
  $("profiles").replaceChildren(...state.profiles.map(p => {
    const div = el("div","profile");
    const row = el("div","row");
    row.append(el("strong","",p.name), el("code","",p.launch));
    div.append(row,el("p","",p.provider + (p.id === "codex" ? " · Codex CLI" : " · Claude Code")));
    return div;
  }));
  $("suggestions").replaceChildren(...state.candidates.map(g => {
    const b = el("button","choice",g.title + " →");
    b.onclick = () => find(String(g.chatId));
    return b;
  }));
}

function show(block, title) {
  $("modal-title").textContent = title;
  $("problem").hidden = true;
  for (const id of ["editor","confirm","connect"]) $(id).hidden = id !== block;
  if (!modal.open) modal.showModal();
}

function find(ref) {
  return action(async () => {
    const chat = await request("inspect",{ ref });
    target = state.groups.find(g => g.chatId === chat.chatId) || chat;
    $("selected").replaceChildren(identity(chat,el("p","summary", String(chat.chatId))));
    options($("profile"),target.profile || "default");
    $("profile").onchange();
    $("scope").textContent = chat.forum ? "Каждая тема получит отдельный разговор." : "Все сообщения группы попадут в один разговор.";
    $("save").textContent = target.profile ? "Сохранить" : "Подключить";
    show("editor",target.profile ? "Изменить профиль" : "Выбрать профиль");
  });
}

function save(g, profile, enabled) {
  return action(async () => {
    const name = state.profiles.find(p => p.id === profile).name;
    render(await request("groups",{action:"save",chatId:g.chatId,profile,enabled}));
    modal.close();
    toast(g.title + " · " + (enabled ? name : "На паузе"));
  });
}

$("profile").onchange = () => {
  const p = state.profiles.find(v => v.id === $("profile").value);
  $("detail").textContent = p.provider + " · " + p.launch;
};
$("editor").onsubmit = e => { e.preventDefault(); save(target, $("profile").value, true); };
$("lookup").onsubmit = e => { e.preventDefault(); find($("ref").value); };
$("remove").onclick = () => action(async () => {
  render(await request("groups",{action:"remove",chatId:target.chatId}));
  modal.close();
  toast("Группа отключена");
});
$("close").onclick = $("cancel").onclick = () => modal.close();
$("back").onclick = () => show("connect","Подключить группу");
$("add").onclick = () => { $("ref").value = ""; $("back").onclick(); reload(); };
function reload() { return action(async () => render(await request("groups"))); }
$("reload").onclick = $("sync").onclick = reload;
document.addEventListener("visibilitychange", () => { if (!document.hidden && !saving && !modal.open) reload(); });
reload();
