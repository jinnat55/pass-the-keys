import { KIND, KINDS, summarise, drift, headline } from "./analyze.js";
import { buildPlan, askSentence } from "./planner.js";
import { parseAny, parseTeamJson, LOG_COMMAND } from "./parse.js";
import { loadModel, keywordKind } from "./classify.js";

// Chosen to stay distinct for the common forms of colour blindness and to carry white text.
const COLORS = ["#2563c9", "#c2540a", "#0b7f6d", "#b0347c", "#6d4bc4", "#8a6d00", "#b3303b", "#3a6b1f", "#00718f", "#7a4a2a", "#4a5568", "#9b2fae"];
const STORE = "pass-the-keys:v1";
const $ = (s) => document.querySelector(s);

// Build DOM nodes. Text always goes in as text, so file names and notes cannot inject markup.
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "style") node.style.cssText = v;
    else if (k in node && k !== "list") node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...kids.flat().filter((x) => x !== null && x !== false));
  return node;
}

const SAMPLE_TASKS = [
  { title: "Add the rain forecast to watering", kind: "core", hours: 4 },
  { title: "Alert when the water tank is low", kind: "core", hours: 3 },
  { title: "History chart on the dashboard", kind: "interface", hours: 3 },
  { title: "Tests for the scheduler", kind: "tests", hours: 2 },
  { title: "Auto-start on the Raspberry Pi", kind: "setup", hours: 2 },
  { title: "Record the demo video", kind: "docs", hours: 2 },
  { title: "Meeting notes and task board", kind: "coord", hours: 2 },
];

const state = { data: null, summary: null, me: 0, mode: "first", tasks: [], wants: {}, board: null };
let example = null;

const color = (id) => COLORS[id % COLORS.length];
const name = (id) => state.data.people[id];
const chip = (id) => el("span", { className: "chip" }, el("i", { className: "swatch", style: `--c:${color(id)}` }), name(id));

function save() {
  try {
    if (state.data.example) localStorage.removeItem(STORE);
    else localStorage.setItem(STORE, JSON.stringify({ data: state.data, me: state.me, tasks: state.tasks, wants: state.wants }));
  } catch { /* storage can be full or blocked; the page still works */ }
}

function use(data, extra = {}) {
  state.data = data;
  state.data.offline ||= [];
  state.me = extra.me ?? data.me ?? 0;
  state.tasks = extra.tasks ?? (data.example ? structuredClone(SAMPLE_TASKS) : [{ title: "", kind: "core", hours: 3 }]);
  state.wants = extra.wants ?? (data.example ? { [data.me]: ["core"] } : {});
  state.mode = "first";
  $("#plan").replaceChildren();
  renderAll();
  save();
}

// ---- keyboard ------------------------------------------------------------
const ownerFor = (file) => (state.mode === "first" ? file.first : file.owner);
const colorFor = (file) => color(ownerFor(file));

function describe(file) {
  const parts = file.owners.map((o) => `${name(o.id)} ${o.n}`).join(", ");
  const unit = state.data.source === "log" ? "lines added" : "lines today";
  $("#key-info").replaceChildren(el("b", {}, file.path), ` · ${KIND[file.kind].label} · started by ${name(file.first)} · ${unit}: ${parts}`);
}

function flatBoard(host) {
  const draw = (files, colorOf) => {
    host.replaceChildren(el("div", { className: "flat" }, files.map((f) =>
      el("button", { type: "button", style: `--c:${colorOf(f)}`, onclick: () => describe(f) }, f.path.split("/").pop()))));
  };
  let files = [];
  return { set(list, colorOf) { files = list; draw(files, colorOf); return { hidden: 0 }; }, recolor(colorOf) { draw(files, colorOf); } };
}

function renderLegend() {
  const held = (id) => state.summary.files.filter((f) => ownerFor(f) === id).length;
  $("#legend").replaceChildren(...state.data.people.map((_, id) =>
    el("li", {}, el("i", { className: "swatch", style: `--c:${color(id)}` }), name(id), el("small", {}, `${held(id)} ${held(id) === 1 ? "key" : "keys"}`))));
}

function renderBoard() {
  const { hidden } = state.board.set(state.summary.files, colorFor);
  const moved = state.summary.files.filter((f) => f.first !== f.owner).length;
  $("#board-note").textContent = [
    state.data.source === "log" ? "Quick look: based on lines added, not lines that survive." : `${moved} ${moved === 1 ? "key has" : "keys have"} changed hands.`,
    hidden ? `${hidden} smaller files are in the table only.` : "",
    ...(state.data.warnings || []).slice(0, 2),
  ].filter(Boolean).join(" ");
}

function setMode(mode) {
  state.mode = mode;
  for (const b of document.querySelectorAll(".switch button")) {
    b.setAttribute("aria-checked", String(b.dataset.mode === mode));
    b.tabIndex = b.dataset.mode === mode ? 0 : -1;
  }
  renderLegend();
  state.board.recolor(colorFor);
}

function renderTable() {
  const head = el("tr", {}, ["File", "Kind (change if wrong)", "Started by", "Holds it now", "Lines"].map((t) => el("th", { scope: "col" }, t)));
  const rows = state.summary.files.map((f) => el("tr", {},
    el("td", {}, f.path),
    el("td", {}, el("select", {
      "aria-label": `Kind of ${f.path}`,
      onchange: (e) => { (state.data.overrides ||= {})[f.path] = e.target.value; refresh(); save(); },
    }, KINDS.map((k) => el("option", { value: k.id, selected: k.id === f.kind }, k.label)))),
    el("td", {}, name(f.first)), el("td", {}, name(f.owner)), el("td", {}, String(f.lines))));
  $("#file-table").replaceChildren(head, ...rows);
}

// ---- who does what ---------------------------------------------------------
const num = (x) => (Math.round(x * 10) / 10).toString();

function renderPeople() {
  const { people, flows } = state.summary;
  const max = Math.max(1, ...people.flatMap((p) => Object.values(p.work)));
  $("#people").replaceChildren(...people.map((p) => {
    const d = drift(state.data, p.id, state.data.overrides);
    const change = d && Math.abs(d.late - d.early) >= 0.2
      ? `Hands-on share of commits went from ${Math.round(d.early * 100)}% in the first half to ${Math.round(d.late * 100)}% in the second.`
      : null;
    return el("article", { className: `person${p.id === state.me ? " is-me" : ""}`, style: `--c:${color(p.id)}` },
      el("h3", {}, p.name, p.id === state.me ? el("small", {}, "you") : null),
      el("p", { className: "big" }, p.total ? `${Math.round(p.handsShare * 100)}%` : "–"),
      el("p", {}, `hands-on, from ${num(p.total)} pieces of work`),
      KINDS.map((k) => el("div", { className: "bar-row" },
        el("span", {}, k.label),
        el("div", { className: "bar" }, el("i", { className: k.hands ? "" : "support", style: `--w:${(p.work[k.id] / max) * 100}%` })),
        el("span", {}, num(p.work[k.id])))),
      change ? el("p", { className: "drift" }, change) : null);
  }));

  const taken = $("#taken");
  if (state.data.source === "log") {
    taken.replaceChildren(el("p", { className: "sub" }, "To see whose lines were rewritten, use the ptk.py export. A pasted log does not carry that."));
  } else if (!flows.length) {
    taken.replaceChildren(el("h3", {}, "Rewrites"), el("p", { className: "sub" }, "No one's code lines were removed or rewritten by a teammate."));
  } else {
    taken.replaceChildren(el("h3", {}, "Whose lines were rewritten, and by whom"), ...flows.map((f) =>
      el("div", { className: "flow" }, chip(f.from), `${f.lines} lines removed or rewritten by`, chip(f.to),
        f.paths.sort((a, b) => b.lines - a.lines).slice(0, 4).map((x) => el("code", {}, `${x.path} ${x.lines}`)))));
  }
}

// ---- offline work ------------------------------------------------------------
let classifier = null;
async function classify(text) {
  const status = $("#engine");
  try {
    if (!classifier) {
      status.textContent = "Sorter: loading the on-device model (about 50 MB, from this site)…";
      classifier = await loadModel();
    }
    const result = await classifier(text);
    status.textContent = "Sorter: MiniLM language model, running on this device.";
    return result;
  } catch (err) {
    console.warn("Model unavailable, using keyword rules.", err);
    status.textContent = "Sorter: the model could not load here, so simple keyword rules are used. Please check each choice.";
    return keywordKind(text);
  }
}

function renderOffline() {
  const list = state.data.offline;
  $("#offline-list").replaceChildren(...list.map((item, i) =>
    el("li", { className: item.sure === false ? "unsure" : "" },
      chip(item.person),
      el("span", {}, item.text, item.sure === false ? el("span", { className: "flag" }, "Not sure about this one. Please check.") : null),
      el("select", {
        "aria-label": `Kind of work: ${item.text}`,
        onchange: (e) => { item.kind = e.target.value; item.sure = true; refresh(); save(); },
      }, item.kind ? null : el("option", { value: "", selected: true }, "Sorting…"),
      KINDS.map((k) => el("option", { value: k.id, selected: k.id === item.kind }, k.label))),
      el("button", { type: "button", className: "icon", "aria-label": `Remove: ${item.text}`, onclick: () => { list.splice(i, 1); refresh(); save(); } }, "✕"))));
}

// Sort any notes that arrive without a kind (the example team's, or imported ones).
async function sortPending() {
  const data = state.data;
  for (const item of data.offline.filter((o) => !o.kind)) {
    const result = await classify(item.text);
    if (state.data !== data) return;
    item.kind = result.kind;
    item.sure = result.sure;
    refresh();
  }
  save();
}

// ---- next sprint -------------------------------------------------------------
function renderTasks() {
  $("#tasks").replaceChildren(...state.tasks.map((t, i) => el("li", {},
    el("input", { type: "text", value: t.title, maxLength: 80, placeholder: "What needs doing?", "aria-label": `Task ${i + 1}`, oninput: (e) => { t.title = e.target.value; save(); } }),
    el("select", { "aria-label": `Kind of task ${i + 1}`, onchange: (e) => { t.kind = e.target.value; save(); } },
      KINDS.map((k) => el("option", { value: k.id, selected: k.id === t.kind }, k.label))),
    el("input", { type: "number", min: 1, max: 40, value: t.hours, "aria-label": `Hours for task ${i + 1}`, onchange: (e) => { t.hours = Math.min(40, Math.max(1, Number(e.target.value) || 1)); e.target.value = t.hours; save(); } }),
    el("button", { type: "button", className: "icon", "aria-label": `Remove task ${i + 1}`, onclick: () => { state.tasks.splice(i, 1); renderTasks(); save(); } }, "✕"))));

  $("#wants").replaceChildren(...state.data.people.map((_, id) => el("fieldset", { className: "want" },
    el("legend", {}, chip(id)),
    KINDS.filter((k) => k.hands).map((k) => el("label", {},
      el("input", {
        type: "checkbox", checked: (state.wants[id] || []).includes(k.id),
        onchange: (e) => {
          const set = new Set(state.wants[id] || []);
          if (e.target.checked) set.add(k.id); else set.delete(k.id);
          state.wants[id] = [...set];
          save();
        },
      }), el("span", {}, k.label))))));
}

async function copy(text, button) {
  const label = button.textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
  catch { button.textContent = "Select and copy by hand"; }
  setTimeout(() => { button.textContent = label; }, 1600);
}

function renderPlan() {
  const out = $("#plan");
  const tasks = state.tasks.filter((t) => t.title.trim());
  if (!tasks.length) { out.replaceChildren(el("p", { className: "error" }, "Add at least one task with a name first.")); return; }
  if (state.data.people.length < 2) { out.replaceChildren(el("p", { className: "error" }, "Passing the keys needs at least two people.")); return; }
  const { rows, people } = buildPlan(tasks, state.summary, state.wants);

  const after = people.map((p, i) => p.pastHands + rows.filter((r) => r.driver === i && KIND[r.kind].hands).reduce((a, r) => a + r.hours, 0));
  const share = (list) => { const t = list.reduce((a, b) => a + b, 0); return list.map((x) => (t ? x / t : 0)); };
  const was = share(people.map((p) => p.pastHands));
  const will = share(after);
  const pct = (x) => `${Math.round(x * 100)}%`;

  const ask = askSentence(rows, state.summary, state.me);
  const text = rows.map((r) => `${r.title} (${r.hours}h): ${name(r.driver)}${r.navigator === null ? "" : `, navigator ${name(r.navigator)}`}`).join("\n");

  out.replaceChildren(
    el("div", { className: "plan-grid" }, rows.map((r, i) => el("div", { className: "assign", style: `--c:${color(r.driver)};--i:${i}` },
      el("div", {}, el("b", {}, r.title), el("small", {}, `${KIND[r.kind].label} · ${r.hours}h`)),
      el("div", {}, el("small", {}, KIND[r.kind].hands ? "Drives (types, builds)" : "Owns"), el("div", {}, chip(r.driver))),
      el("div", {}, r.navigator === null ? null : [el("small", {}, "Navigates (no keyboard)"), el("div", {}, chip(r.navigator))])))),
    el("div", { className: "shift" },
      el("h3", {}, "Share of all hands-on work, before and after this sprint"),
      people.map((p, i) => el("div", { className: "shift-row" }, chip(p.id),
        el("div", {}, el("div", { className: "bar" }, el("i", { style: `--w:${was[i] * 100}%;opacity:.4;--c:${color(p.id)}` })),
          el("div", { className: "bar", style: "margin-top:4px" }, el("i", { style: `--w:${will[i] * 100}%;--c:${color(p.id)}` }))),
        el("span", {}, `${pct(was[i])} → ${pct(will[i])}`))),
      el("small", {}, `An even split would be ${pct(1 / people.length)} each. Past work is scaled to this sprint's hours.`)),
    el("div", { className: "ask" },
      ask ? [el("small", {}, "Something you can say to your team"), el("p", {}, `“${ask}”`),
        el("button", { type: "button", className: "btn", onclick: (e) => copy(ask, e.currentTarget) }, "Copy sentence")] : null,
      el("button", { type: "button", className: "btn", onclick: (e) => copy(text, e.currentTarget) }, "Copy the whole plan")));
}

// ---- glue ----------------------------------------------------------------------
function summariseNow() {
  state.summary = summarise(state.data, { overrides: state.data.overrides, offline: state.data.offline });
}

// Recompute and redraw what depends on kinds of work.
function refresh() {
  const before = state.summary.files.map((f) => f.kind).join();
  summariseNow();
  $("#headline").textContent = headline(state.summary, state.me);
  if (before !== state.summary.files.map((f) => f.kind).join()) { renderBoard(); renderTable(); }
  renderPeople();
  renderOffline();
}

function renderAll() {
  summariseNow();
  $("#project-label").textContent = state.data.example ? "Example team · fictional students, real git history" : state.data.project;
  const options = () => state.data.people.map((p, i) => el("option", { value: i, selected: i === state.me }, p));
  $("#me").replaceChildren(...options());
  $("#off-who").replaceChildren(...options());
  $("#headline").textContent = headline(state.summary, state.me);
  for (const b of document.querySelectorAll(".switch button")) b.setAttribute("aria-checked", String(b.dataset.mode === state.mode));
  renderLegend();
  renderBoard();
  renderTable();
  renderPeople();
  renderOffline();
  renderTasks();
}

function load(text) {
  try {
    const data = parseAny(text);
    use(data);
    $("#data-error").textContent = "";
    $("#data-dialog").close();
    scrollTo({ top: 0 });
    sortPending();
  } catch (err) {
    $("#data-error").textContent = err.message;
  }
}

function wire() {
  const dialog = $("#data-dialog");
  $("#open-data").addEventListener("click", () => { $("#data-error").textContent = ""; dialog.showModal(); });
  $("#log-cmd").textContent = LOG_COMMAND;
  $("#copy-cmd").addEventListener("click", (e) => copy(LOG_COMMAND, e.currentTarget));
  $("#use-paste").addEventListener("click", () => load($("#paste").value));
  $("#use-example").addEventListener("click", () => { use(structuredClone(example)); dialog.close(); sortPending(); });
  const readFile = async (file) => {
    if (!file) return;
    if (file.size > 8e6) { $("#data-error").textContent = "That file is larger than 8 MB. Export fewer commits with --max-commits."; return; }
    load(await file.text());
  };
  $("#file").addEventListener("change", (e) => { readFile(e.target.files[0]); e.target.value = ""; });
  const drop = $("#drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); readFile(e.dataTransfer.files[0]); });

  const radios = [...document.querySelectorAll(".switch button")];
  radios.forEach((b, i) => {
    b.addEventListener("click", () => setMode(b.dataset.mode));
    b.addEventListener("keydown", (e) => {
      if (!e.key.startsWith("Arrow")) return;
      e.preventDefault();
      const next = radios[(i + 1) % radios.length];
      next.focus();
      setMode(next.dataset.mode);
    });
  });
  radios[1].tabIndex = -1;

  $("#me").addEventListener("change", (e) => { state.me = Number(e.target.value); refresh(); save(); });
  $("#offline-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("#off-text").value.trim();
    if (!text) return;
    state.data.offline.push({ person: Number($("#off-who").value), text });
    $("#off-text").value = "";
    renderOffline();
    await sortPending();
  });
  $("#add-task").addEventListener("click", () => {
    if (state.tasks.length >= 12) return;
    state.tasks.push({ title: "", kind: "core", hours: 3 });
    renderTasks();
    $("#tasks li:last-child input").focus();
  });
  $("#make-plan").addEventListener("click", renderPlan);
}

async function start() {
  wire();
  try { await document.fonts.load('700 40px "Space Grotesk"'); } catch { /* fallback font is fine */ }
  try {
    const { createKeyboard } = await import("./keyboard3d.js");
    state.board = createKeyboard($("#board"), { onSelect: describe });
  } catch (err) {
    console.warn("3D unavailable, showing flat keys.", err);
    state.board = flatBoard($("#board"));
  }
  const response = await fetch("data/demo.json");
  if (!response.ok) throw new Error(`Could not load the example team (${response.status}).`);
  example = parseTeamJson(await response.text());
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* ignore a damaged save */ }
  try {
    if (saved) use(parseTeamJson(JSON.stringify(saved.data)), saved); else use(structuredClone(example));
  } catch { use(structuredClone(example)); }
  document.body.dataset.ready = "1";
  sortPending();
}

start().catch((err) => {
  console.error(err);
  $("#headline").textContent = "The page could not start. If you opened the file directly, serve the folder instead: python3 -m http.server";
});
