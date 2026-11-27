import "./style.css";
import { EditorView } from "@codemirror/view";
import type { EditorState } from "@codemirror/state";
import { allPass, check, htmlFiles, moveInlineCss, parseRgb, type Files, type RuleResult, type TextSample } from "./checker";
import { CHEATSHEET } from "./cheatsheet";
import { searchUrl } from "./data";
import { fontSize, fontTheme, makeState } from "./editor";
import { buildSrcdoc, resolveLink } from "./preview";
import { initStorage, store, storageWarning, uid, type Project, type Snapshot } from "./storage";
import { BLANK, NEW_PAGE } from "./templates";
import { normalisePath, unzipProject, zipProject } from "./zip";

// ---------- tiny helpers ----------

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

type Kid = Node | string | null | undefined | false | Kid[];
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat(Infinity as 1) as Kid[]) if (kid != null && kid !== false) el.append(kid as Node | string);
  return el;
}

/** replaceChildren that skips the false/null bits of conditional markup */
const fill = (el: Element, ...kids: Kid[]) => el.replaceChildren(...h("div", {}, ...kids).childNodes);

const prefs = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem("visor:pref:" + k);
      return v === null ? d : (JSON.parse(v) as T);
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem("visor:pref:" + k, JSON.stringify(v));
    } catch {}
  },
};

const isNarrow = () => window.matchMedia("(max-width: 899px)").matches;

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} hr ago`;
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "my-site";

// ---------- toasts + dialogs ----------

interface ToastAction { label: string; run: () => void }
function toast(msg: string, opts: { actions?: ToastAction[]; sticky?: boolean; ms?: number } = {}) {
  const close = () => el.remove();
  const el = h(
    "div",
    { class: "toast", role: "status" },
    h("span", {}, msg),
    ...(opts.actions ?? []).map((a) => h("button", { class: "btn small", onclick: () => (a.run(), close()) }, a.label)),
    h("button", { class: "btn small icon", "aria-label": "dismiss", onclick: close }, "✕"),
  );
  const box = $("toasts");
  for (const old of [...box.children]) if (old.firstElementChild?.textContent === msg) old.remove();
  box.append(el);
  while (box.children.length > 3) box.firstElementChild!.remove();
  if (!opts.sticky) setTimeout(close, opts.ms ?? 4000);
  return close;
}

interface AskButton { label: string; value: string; primary?: boolean; danger?: boolean }
interface AskOpts {
  title: string;
  text?: string;
  input?: { label: string; value: string; validate?: (v: string) => string | null };
  buttons: AskButton[];
}
function ask(opts: AskOpts): Promise<{ button: string; value: string } | null> {
  const dlg = $<HTMLDialogElement>("dialog");
  return new Promise((resolve) => {
    let result: { button: string; value: string } | null = null;
    const input = opts.input ? h("input", { type: "text", value: opts.input.value, "aria-label": opts.input.label, spellcheck: "false", autocomplete: "off" }) : null;
    const err = h("div", { class: "err", role: "alert" });
    const finish = (b: AskButton) => {
      const value = input?.value.trim() ?? "";
      if (input && opts.input?.validate && !b.danger && b.value !== "cancel") {
        const problem = opts.input.validate(value);
        if (problem) {
          err.textContent = problem;
          input.focus();
          return;
        }
      }
      result = b.value === "cancel" ? null : { button: b.value, value };
      dlg.close();
    };
    const buttons = opts.buttons.map((b) =>
      h(
        "button",
        { class: `btn${b.primary ? " primary" : ""}${b.danger ? " danger" : ""}`, type: "button", onclick: () => finish(b) },
        b.label,
      ),
    );
    input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const p = opts.buttons.find((b) => b.primary);
        if (p) finish(p);
      }
    });
    fill(dlg,
      h("h2", {}, opts.title),
      opts.text ? h("p", {}, opts.text) : null,
      opts.input ? h("label", { class: "sr" }, opts.input.label) : null,
      input,
      input ? err : null,
      h("div", { class: "buttons" }, ...buttons),
    );
    dlg.setAttribute("aria-label", opts.title);
    dlg.addEventListener("close", () => resolve(result), { once: true });
    dlg.showModal();
    (input ?? buttons.find((b) => b.classList.contains("primary")) ?? buttons[0])?.focus();
    input?.select();
  });
}

const confirmAsk = async (title: string, text: string, yes: string) =>
  !!(await ask({ title, text, buttons: [{ label: "nah, keep it", value: "cancel" }, { label: yes, value: "yes", danger: true }] }));

// ---------- state ----------

let project: Project;
let files: Files = {};
let current = "index.html";
let previewPage = "index.html";
const states = new Map<string, EditorState>();
let editorSize = prefs.get("font", 14);
let view: EditorView;
let samples: TextSample[] | null = null;
let results: RuleResult[] = [];
let wasAllPass: boolean | null = null;
let lastSnapshotKey = "";
let editedThisSession = false;

// ---------- saving ----------

const dirty = new Set<string>();
let saveTimer = 0;
function setSave(text: string, bad = false) {
  const el = $("save-status");
  el.textContent = text;
  el.classList.toggle("bad", bad);
}
function markDirty(path: string) {
  dirty.add(path);
  setSave("saving…");
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, 250);
}
async function flush() {
  clearTimeout(saveTimer);
  const paths = [...dirty];
  dirty.clear();
  try {
    for (const p of paths) if (p in files) await store.putFile(project.id, p, files[p]);
    if (paths.length) {
      project.updated = Date.now();
      await store.putProject(project);
    }
    setSave(store.kind === "indexeddb" ? "saved ✓" : "saved (backup spot) ✓");
  } catch {
    setSave("couldn't save! download your work", true);
  }
}

async function snapshot(reason: string, onlyIfChanged = false) {
  const key = JSON.stringify(files);
  if (onlyIfChanged && key === lastSnapshotKey) return;
  lastSnapshotKey = key;
  try {
    await store.putSnapshot({ id: uid(), projectId: project.id, at: Date.now(), reason, files: { ...files } });
  } catch {}
  if (!$("panel-time").hidden) renderTime();
}

/** swap every file at once (restore, import, delete, rename…) */
async function replaceFiles(next: Files, open?: string) {
  if (!Object.keys(next).length) next = { ...BLANK };
  for (const p of Object.keys(files)) if (!(p in next)) await store.deleteFile(project.id, p).catch(() => {});
  files = { ...next };
  for (const p of Object.keys(files)) dirty.add(p);
  await flush();
  states.clear();
  current = open && open in files ? open : current in files ? current : "index.html" in files ? "index.html" : sortedFiles()[0];
  view.setState(stateFor(current));
  view.dispatch({ effects: fontSize.reconfigure(fontTheme(editorSize)) });
  $("current-file").textContent = current;
  renderFileList();
  renderPreview();
}

// ---------- editor ----------

function onEdit(path: string, text: string) {
  files[path] = text;
  editedThisSession = true;
  markDirty(path);
  schedulePreview();
  runChecks(); // fast static re-check, the preview re-measures readability after it loads
}

function stateFor(path: string) {
  let s = states.get(path);
  if (!s) {
    s = makeState(path, files[path] ?? "", (t) => onEdit(path, t), editorSize);
    states.set(path, s);
  }
  return s;
}

function openFile(path: string, line?: number) {
  if (!(path in files)) return;
  if (path !== current) {
    states.set(current, view.state);
    current = path;
    view.setState(stateFor(path));
    view.dispatch({ effects: fontSize.reconfigure(fontTheme(editorSize)) });
  }
  if (line) {
    const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
    view.dispatch({ selection: { anchor: l.from, head: l.to }, scrollIntoView: true });
  }
  $("current-file").textContent = path;
  if (path.endsWith(".html") && previewPage !== path) {
    previewPage = path;
    renderPreview();
  }
  renderFileList();
  if (isNarrow()) setView("editor");
  view.focus();
}

function setFont(px: number) {
  editorSize = Math.max(10, Math.min(36, px));
  prefs.set("font", editorSize);
  view.dispatch({ effects: fontSize.reconfigure(fontTheme(editorSize)) });
}

// ---------- files sidebar ----------

function sortedFiles() {
  return Object.keys(files).sort((a, b) => {
    const rank = (p: string) => (p === "index.html" ? 0 : p.endsWith(".html") ? 1 : 2);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
}

function validName(kind: "html" | "css", existing: string | null) {
  return (raw: string) => {
    const v = withExt(raw, kind);
    if (!raw) return "give it a name first";
    if (!new RegExp(`^[\\w-]+\\.${kind}$`).test(v)) return `use letters, numbers, - or _ (no spaces), ending in .${kind}`;
    if (v !== existing && v in files) return `you already have a file called ${v}`;
    return null;
  };
}
const withExt = (raw: string, kind: "html" | "css") => {
  const v = normalisePath(raw.trim());
  return /\.\w+$/.test(v) ? v : `${v}.${kind}`;
};

function renderFileList() {
  const list = $("file-list");
  list.replaceChildren(
    ...sortedFiles().map((p) =>
      h(
        "li",
        { "aria-current": p === current ? "true" : null },
        h("button", { class: `file-open${p.endsWith(".css") ? " css" : ""}`, onclick: () => openFile(p), title: p }, p),
        p !== "index.html" && h("button", { class: "file-act", "aria-label": `rename ${p}`, title: "rename", onclick: () => renameFile(p) }, "✎"),
        p !== "index.html" && h("button", { class: "file-act", "aria-label": `delete ${p}`, title: "delete", onclick: () => deleteFile(p) }, "✕"),
      ),
    ),
  );
  renderPageSelect();
}

async function addFile(kind: "html" | "css") {
  const r = await ask({
    title: kind === "html" ? "new page" : "new css file",
    text: kind === "html" ? "what should the page be called? like about or gallery" : "what should the css file be called?",
    input: { label: "file name", value: kind === "html" ? "about.html" : "extra.css", validate: validName(kind, null) },
    buttons: [{ label: "cancel", value: "cancel" }, { label: "make it", value: "ok", primary: true }],
  });
  if (!r) return;
  const name = withExt(r.value, kind);
  files[name] = kind === "html" ? NEW_PAGE(name) : `/* ${name} */\n`;
  markDirty(name);
  renderFileList();
  openFile(name);
  toast(kind === "html" ? `made ${name}! link to it with <a href="${name}">` : `made ${name}! link it in <head> with <link rel="stylesheet" href="${name}">`, { ms: 7000 });
}

async function renameFile(p: string) {
  const kind = p.endsWith(".css") ? "css" : "html";
  const r = await ask({
    title: `rename ${p}`,
    input: { label: "new name", value: p, validate: validName(kind, p) },
    buttons: [{ label: "cancel", value: "cancel" }, { label: "rename", value: "ok", primary: true }],
  });
  if (!r) return;
  const name = withExt(r.value, kind);
  if (name === p) return;
  const next: Files = {};
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ref = new RegExp(`((?:href|src)\\s*=\\s*)(["'])(\\./)?${esc}(#[^"']*)?\\2`, "gi");
  for (const [k, v] of Object.entries(files)) next[k === p ? name : k] = k.endsWith(".html") ? v.replace(ref, (_m, a, q, dot, hash) => `${a}${q}${dot ?? ""}${name}${hash ?? ""}${q}`) : v;
  if (previewPage === p) previewPage = name;
  await replaceFiles(next, current === p ? name : current);
  toast(`renamed to ${name} (links to it got updated too)`);
}

async function deleteFile(p: string) {
  if (!(await confirmAsk(`delete ${p}?`, "you can get it back from the time machine if you change your mind.", "delete it"))) return;
  await snapshot(`before deleting ${p}`);
  const next = { ...files };
  delete next[p];
  await replaceFiles(next);
}

// ---------- preview ----------

const frame = $<HTMLIFrameElement>("preview");
let previewTimer = 0;
let pendingScroll = 0;
let pendingHash = "";
let renderedPage = "";

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = window.setTimeout(renderPreview, 300);
}

function renderPreview() {
  clearTimeout(previewTimer);
  if (!(previewPage in files)) previewPage = "index.html" in files ? "index.html" : (htmlFiles(files)[0] ?? "index.html");
  // keep the scroll position across re-renders of the same page
  try {
    pendingScroll = renderedPage === previewPage ? (frame.contentDocument?.scrollingElement?.scrollTop ?? 0) : 0;
  } catch {
    pendingScroll = 0;
  }
  renderedPage = previewPage;
  frame.srcdoc = buildSrcdoc(files, previewPage);
  renderPageSelect();
}

function renderPageSelect() {
  const sel = $<HTMLSelectElement>("page-select");
  const pages = htmlFiles(files).sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));
  sel.replaceChildren(...pages.map((p) => h("option", { value: p, selected: p === previewPage }, p)));
}

frame.addEventListener("load", () => {
  const doc = frame.contentDocument;
  if (!doc) return;
  if (pendingHash) {
    (doc.getElementById(pendingHash) ?? doc.getElementsByName(pendingHash)[0])?.scrollIntoView();
    pendingHash = "";
  } else if (pendingScroll && doc.scrollingElement) doc.scrollingElement.scrollTop = pendingScroll;
  doc.addEventListener("click", onPreviewClick);
  doc.addEventListener("submit", (e) => e.preventDefault());
  doc.addEventListener("keydown", onKey, true);
  samples = measure(doc);
  runChecks();
});

function onPreviewClick(e: MouseEvent) {
  const a = (e.target as Element | null)?.closest?.("a[href]");
  if (!a) return;
  e.preventDefault();
  const r = resolveLink(a.getAttribute("href") ?? "", files);
  if (r.kind === "hash") {
    const doc = frame.contentDocument;
    (doc?.getElementById(r.hash) ?? doc?.getElementsByName(r.hash)[0])?.scrollIntoView({ behavior: "smooth" });
  } else if (r.kind === "page") {
    previewPage = r.path;
    pendingHash = r.hash;
    renderedPage = "";
    renderPreview();
  } else if (r.kind === "external") {
    window.open(r.url, "_blank", "noopener,noreferrer");
  } else {
    toast(r.path ? `there's no ${r.path} in this project yet. make it with + page` : "this link doesn't go anywhere yet");
  }
}

/** read sizes + colours of the visible text, for the readability rule */
function measure(doc: Document): TextSample[] {
  const win = doc.defaultView;
  if (!win || !doc.body) return [];
  const out: TextSample[] = [];
  const seen = new Set<Element>();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  while ((n = walker.nextNode()) && out.length < 500) {
    const text = n.textContent ?? "";
    const el = n.parentElement;
    if (!text.trim() || !el || seen.has(el)) continue;
    seen.add(el);
    if (/^(style|script|noscript|template)$/i.test(el.tagName)) continue;
    const cs = win.getComputedStyle(el);
    if (cs.visibility === "hidden" || parseFloat(cs.opacity) === 0 || el.getClientRects().length === 0) continue;
    out.push({ text, fontSize: parseFloat(cs.fontSize), color: cs.color, background: effectiveBackground(el, win) });
  }
  return out;
}

function effectiveBackground(el: Element, win: Window): string | null {
  const layers: [number, number, number, number][] = [];
  for (let e: Element | null = el; e; e = e.parentElement) {
    const cs = win.getComputedStyle(e);
    if (cs.backgroundImage && cs.backgroundImage !== "none") return null; // can't measure an image, so don't guess
    const c = parseRgb(cs.backgroundColor);
    if (c && c[3] > 0) {
      layers.push(c);
      if (c[3] >= 1) break;
    }
  }
  let base = [255, 255, 255]; // the preview's canvas is white
  for (const c of layers.reverse()) base = base.map((v, i) => c[i] * c[3] + v * (1 - c[3]));
  return `rgb(${base.map((v) => Math.round(v)).join(", ")})`;
}

// ---------- checker ----------

const ICON: Record<string, string> = { pass: "✓", warn: "!", fail: "✗", info: "✎" };

function runChecks() {
  results = check(files, samples);
  const ok = allPass(results);
  const scored = results.filter((r) => r.status !== "info");
  const passed = scored.filter((r) => r.status === "pass").length;
  $("progress-dots").replaceChildren(...scored.map((r) => h("span", { class: `dot ${r.status}`, title: `${r.label}: ${r.status}` })));
  $("progress-text").textContent = ok ? "ready to ship ✿" : `${passed}/${scored.length} checks`;
  $("open-checker").classList.toggle("ship", ok);
  $("open-checker").setAttribute("aria-label", ok ? "boba drops checker: every check passes, ready to ship" : `boba drops checker: ${passed} of ${scored.length} checks pass`);
  if (ok && wasAllPass === false && samples) celebrate();
  if (samples) wasAllPass = ok;
  if (!$("panel-checker").hidden) renderChecker();
}

function renderChecker() {
  const ok = allPass(results);
  fill($("checker-body"),
    h("p", { class: "disclaimer" }, "this is a self-check, not the real review."),
    ok && h("div", { class: "ship-badge" }, "✿ ready to ship ✿"),
    h(
      "ul",
      { class: "rules" },
      ...results.map((r) =>
        h(
          "li",
          { class: `rule ${r.status}` },
          h("span", { class: "rule-icon", "aria-hidden": "true" }, ICON[r.status]),
          h("span", { class: "rule-label" }, r.label, h("span", { class: "sr" }, `: ${r.status === "info" ? "reminder" : r.status}`)),
          h("span", { class: "rule-msg" }, r.message),
          r.features && r.features.length > 0 && h("span", { class: "rule-msg chips" }, ...r.features.map((f) => h("span", { class: "chip" }, f))),
          (r.file || r.fixable) &&
            r.status !== "pass" &&
            h(
              "span",
              { class: "rule-actions" },
              r.file && h("button", { class: "btn small", onclick: () => openFile(r.file!, r.line) }, r.line ? `show me (line ${r.line})` : `open ${r.file}`),
              r.fixable && r.file && h("button", { class: "btn small", onclick: () => moveCss(r.file!) }, "move it for me"),
            ),
        ),
      ),
    ),
    h("p", { class: "muted" }, "rules from ", h("a", { href: "https://boba.hackclub.com/requirements.html", target: "_blank", rel: "noopener noreferrer" }, "the boba drops requirements"), ". the css file rule is a club rule, so it only warns."),
  );
}

async function moveCss(page: string) {
  await snapshot(`before moving css out of ${page}`);
  await replaceFiles(moveInlineCss(files, page), current);
  toast("moved your css into its own file ✓ (the time machine has the old version)");
}

let lastParty = 0;
function celebrate() {
  if (Date.now() - lastParty < 120_000) return;
  lastParty = Date.now();
  const box = $("confetti");
  const bits = ["✿", "✦", "🧋", "★", "♥"];
  box.replaceChildren(
    ...Array.from({ length: 36 }, (_, i) =>
      h("span", { style: `left:${Math.random() * 100}%;animation-delay:${(i % 12) * 0.06}s;color:${["#c98bb9", "#ecc673", "#93d6a2", "#8fc3e8"][i % 4]}` }, bits[i % bits.length]),
    ),
  );
  setTimeout(() => box.replaceChildren(), 2600);
  toast("every check passes! ready to ship 🧋", { ms: 6000 });
}

// ---------- panels ----------

type PanelName = "checker" | "cheat" | "time" | "projects";
const PANELS: PanelName[] = ["checker", "cheat", "time", "projects"];
const panelButton = (n: PanelName) => $(`open-${n}`);

function togglePanel(name: PanelName, force?: boolean) {
  const panel = $(`panel-${name}`);
  const open = force ?? panel.hidden;
  for (const n of PANELS) {
    $(`panel-${n}`).hidden = true;
    panelButton(n).setAttribute("aria-expanded", "false");
  }
  if (!open) {
    panelButton(name).focus();
    return;
  }
  panel.hidden = false;
  panelButton(name).setAttribute("aria-expanded", "true");
  if (name === "checker") renderChecker();
  if (name === "time") renderTime();
  if (name === "projects") renderProjects();
  panel.querySelector<HTMLElement>(".close")?.focus();
}
const openPanel = () => PANELS.find((n) => !$(`panel-${n}`).hidden);

async function renderTime() {
  const body = $("time-body");
  let snaps: Snapshot[] = [];
  try {
    snaps = await store.listSnapshots(project.id);
  } catch {}
  fill(body,
    h("p", { class: "muted" }, "a snapshot gets taken every 5 minutes, and before anything big (deleting, importing). restore one to go back in time."),
    store.kind !== "indexeddb" && h("p", { class: "disclaimer" }, "this browser only lets us keep the last 5 snapshots."),
    h("div", { class: "row" }, h("button", { class: "btn small", onclick: () => snapshot("saved by hand").then(() => toast("snapshot taken ✓")) }, "take a snapshot now")),
    h("h3", {}, snaps.length ? "snapshots" : "no snapshots yet"),
    h(
      "ul",
      { class: "list" },
      ...snaps.map((s) =>
        h(
          "li",
          {},
          h("span", { class: "name" }, ago(s.at), h("br"), h("span", { class: "meta" }, `${s.reason} · ${Object.keys(s.files).length} files`)),
          h("button", { class: "btn small", onclick: () => restoreSnapshot(s) }, "restore"),
        ),
      ),
    ),
  );
}

async function restoreSnapshot(s: Snapshot) {
  if (!(await confirmAsk("go back in time?", `this puts every file back how it was ${ago(s.at)}. your current files get a snapshot first, so you can come back.`, "restore it"))) return;
  await snapshot("before restoring a snapshot");
  await replaceFiles(s.files);
  toast(`restored from ${ago(s.at)} ✓`);
}

function renderProjects() {
  const name = h("input", { type: "text", value: "my site", "aria-label": "new project name", spellcheck: "false" });
  const listProjects = async () => {
    const all = (await store.listProjects()).sort((a, b) => b.updated - a.updated);
    list.replaceChildren(
      ...all.map((p) =>
        h(
          "li",
          { "aria-current": p.id === project.id ? "true" : null },
          h("span", { class: "name" }, p.name, h("br"), h("span", { class: "meta" }, `edited ${ago(p.updated)}`)),
          p.id === project.id
            ? h("span", { class: "meta" }, "open now")
            : [
                h("button", { class: "btn small", onclick: () => switchProject(p.id).then(() => togglePanel("projects", false)) }, "open"),
                h("button", { class: "btn small danger", "aria-label": `delete project ${p.name}`, onclick: () => deleteProject(p) }, "✕"),
              ],
        ),
      ),
    );
  };
  const deleteProject = async (p: Project) => {
    if (!(await confirmAsk(`delete "${p.name}"?`, "this deletes the whole project and its snapshots from this browser. download it first if you want to keep it.", "delete forever"))) return;
    await store.deleteProject(p.id);
    listProjects();
  };
  const list = h("ul", { class: "list" });
  listProjects();
  $("projects-body").replaceChildren(
    h("h3", {}, "your projects"),
    list,
    h("h3", {}, "start a new one"),
    h("label", { class: "muted" }, "name ", name),
    h(
      "div",
      { class: "row" },
      h("button", { class: "btn primary", onclick: () => createProject(name.value.trim() || "my site", { ...BLANK }).then(() => togglePanel("projects", false)) }, "make new project"),
    ),
  );
}

// ---------- projects ----------

async function createProject(name: string, start: Files) {
  await flush();
  const now = Date.now();
  const p: Project = { id: uid(), name, created: now, updated: now };
  await store.putProject(p);
  for (const [path, text] of Object.entries(start)) await store.putFile(p.id, path, text);
  await switchProject(p.id);
}

async function switchProject(id: string) {
  if (project) await flush();
  const p = (await store.listProjects()).find((x) => x.id === id);
  if (!p) return;
  project = p;
  files = await store.getFiles(id);
  if (!Object.keys(files).length) files = { ...BLANK };
  prefs.set("project", id);
  states.clear();
  current = "index.html" in files ? "index.html" : sortedFiles()[0];
  previewPage = current.endsWith(".html") ? current : "index.html";
  renderedPage = "";
  samples = null;
  wasAllPass = null;
  lastSnapshotKey = JSON.stringify(files);
  const state = stateFor(current);
  if (view) view.setState(state);
  else view = new EditorView({ state, parent: $("editor") });
  view.dispatch({ effects: fontSize.reconfigure(fontTheme(editorSize)) });
  $<HTMLInputElement>("project-name").value = p.name;
  document.title = `${p.name} · visor`;
  $("current-file").textContent = current;
  renderFileList();
  renderPreview();
  runChecks();
  setSave("saved ✓");
}

// ---------- import / export ----------

function download() {
  const data = zipProject(files);
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: "application/zip" }));
  const a = h("a", { href: url, download: `${slug(project.name)}.zip` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  project.lastExport = Date.now();
  store.putProject(project).catch(() => {});
  toast("downloaded! unzip it and upload the files to your username.github.io repo", { ms: 6000 });
}

async function copyText(path: string) {
  const text = files[path] ?? "";
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const ta = h("textarea", { style: "position:fixed;opacity:0" });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    ok = document.execCommand("copy");
    ta.remove();
  }
  if (ok) {
    project.lastExport = Date.now();
    store.putProject(project).catch(() => {});
  }
  toast(ok ? `copied ${path}! paste it into github` : `couldn't copy. click in the editor, press ctrl+a then ctrl+c`);
}

async function importFiles(list: FileList) {
  let incoming: Files = {};
  let name = "imported site";
  try {
    for (const f of Array.from(list)) {
      if (/\.zip$/i.test(f.name)) {
        Object.assign(incoming, unzipProject(new Uint8Array(await f.arrayBuffer())));
        name = f.name.replace(/\.zip$/i, "");
      } else if (/\.(html?|css)$/i.test(f.name)) incoming[normalisePath(f.name)] = await f.text();
    }
  } catch {
    toast("hmm, couldn't open that zip. is it the one you downloaded from here?");
    return;
  }
  incoming = Object.fromEntries(Object.entries(incoming).filter(([p]) => /^[^/]+\.(html|css)$/.test(p) || /\.(html|css)$/.test(p)));
  const paths = Object.keys(incoming);
  if (!paths.length) {
    toast("couldn't find any .html or .css files in that");
    return;
  }
  const r = await ask({
    title: `import ${paths.length} file${paths.length === 1 ? "" : "s"}`,
    text: `${paths.slice(0, 6).join(", ")}${paths.length > 6 ? "…" : ""}. open them as a new project, or put them in this one (files with the same name get replaced)?`,
    buttons: [
      { label: "cancel", value: "cancel" },
      { label: "add to this project", value: "merge" },
      { label: "new project", value: "new", primary: true },
    ],
  });
  if (!r) return;
  if (r.button === "new") await createProject(name, incoming);
  else {
    await snapshot("before importing");
    await replaceFiles({ ...files, ...incoming });
  }
  toast(`imported ${paths.length} file${paths.length === 1 ? "" : "s"} ✓`);
}

// ---------- search this ----------

function searchThis() {
  const s = view.state;
  const sel = s.sliceDoc(s.selection.main.from, s.selection.main.to).trim();
  const word = sel || (() => {
    const r = s.wordAt(s.selection.main.head);
    return r ? s.sliceDoc(r.from, r.to) : "";
  })();
  const lang = current.endsWith(".css") ? "css" : /^[a-z]+-[a-z-]+$/.test(word) ? "css" : "html";
  window.open(searchUrl(word ? `${lang} ${word.slice(0, 60)} mdn` : `${lang} tutorial mdn`), "_blank", "noopener,noreferrer");
}

// ---------- present, theme, layout, keys ----------

function present(on = !document.body.classList.contains("presenting")) {
  document.body.classList.toggle("presenting", on);
  if (on) {
    renderPreview();
    $("preview-pane").requestFullscreen?.().catch(() => {});
    frame.focus();
  } else {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    $("present").focus();
  }
}
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && document.body.classList.contains("presenting")) present(false);
});

function setTheme(t: "dark" | "light") {
  document.documentElement.dataset.theme = t;
  prefs.set("theme", t);
  const b = $("theme");
  b.textContent = t === "dark" ? "☾" : "☀";
  b.setAttribute("aria-label", t === "dark" ? "switch to light theme" : "switch to dark theme");
}

function setView(v: "editor" | "preview") {
  document.body.dataset.view = v;
  $("tab-editor").setAttribute("aria-selected", String(v === "editor"));
  $("tab-preview").setAttribute("aria-selected", String(v === "preview"));
}

function setSplit(pct: number) {
  pct = Math.max(20, Math.min(80, pct));
  $("split").style.setProperty("--split", pct + "%");
  $("divider").setAttribute("aria-valuenow", String(Math.round(pct)));
  prefs.set("split", pct);
}

function setFilesOpen(open: boolean) {
  document.body.classList.toggle("files-closed", !open);
  $("toggle-files").setAttribute("aria-expanded", String(open));
  prefs.set("files", open);
}

function onKey(e: KeyboardEvent) {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && k === "s") {
    e.preventDefault();
    e.stopPropagation();
    const was = dirty.size;
    flush().then(() => setSave(was ? "saved ✓" : "already saved! ✿"));
  } else if (mod && k === "enter") {
    e.preventDefault();
    e.stopPropagation();
    renderPreview();
  } else if (mod && k === "p") {
    e.preventDefault();
    e.stopPropagation();
    present();
  } else if (k === "escape" && !$<HTMLDialogElement>("dialog").open) {
    if (document.body.classList.contains("presenting")) present(false);
    else if (openPanel()) togglePanel(openPanel()!, false);
  }
}

function bindUi() {
  window.addEventListener("keydown", onKey, true);
  $("toggle-files").onclick = () => setFilesOpen(document.body.classList.contains("files-closed"));
  $("font-down").onclick = () => setFont(editorSize - 2);
  $("font-up").onclick = () => setFont(editorSize + 2);
  $("theme").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  $("present").onclick = () => present(true);
  $("download").onclick = download;
  $("copy-file").onclick = () => copyText(current);
  $("search-this").onclick = searchThis;
  $("refresh").onclick = renderPreview;
  $("add-page").onclick = () => addFile("html");
  $("add-css").onclick = () => addFile("css");
  $("import").onclick = () => $<HTMLInputElement>("import-input").click();
  $<HTMLInputElement>("import-input").onchange = (e) => {
    const input = e.target as HTMLInputElement;
    if (input.files?.length) importFiles(input.files).finally(() => (input.value = ""));
  };
  $("tab-editor").onclick = () => setView("editor");
  $("tab-preview").onclick = () => setView("preview");
  $<HTMLSelectElement>("page-select").onchange = (e) => {
    previewPage = (e.target as HTMLSelectElement).value;
    renderPreview();
  };
  $<HTMLInputElement>("project-name").onchange = (e) => {
    const input = e.target as HTMLInputElement;
    project.name = input.value.trim() || "my site";
    input.value = project.name;
    document.title = `${project.name} · visor`;
    store.putProject(project).catch(() => {});
  };
  for (const n of PANELS) {
    panelButton(n).onclick = () => togglePanel(n);
    $(`panel-${n}`).querySelector<HTMLElement>(".close")!.onclick = () => togglePanel(n, false);
  }
  $("cheat-body").innerHTML = CHEATSHEET;

  // draggable divider
  const div = $("divider");
  div.addEventListener("pointerdown", (e) => {
    div.setPointerCapture(e.pointerId);
    document.body.classList.add("dragging");
    div.classList.add("dragging");
  });
  div.addEventListener("pointermove", (e) => {
    if (!div.hasPointerCapture(e.pointerId)) return;
    const r = $("split").getBoundingClientRect();
    setSplit(((e.clientX - r.left) / r.width) * 100);
  });
  const stop = () => {
    document.body.classList.remove("dragging");
    div.classList.remove("dragging");
  };
  div.addEventListener("pointerup", stop);
  div.addEventListener("pointercancel", stop);
  div.addEventListener("keydown", (e) => {
    const now = parseFloat(div.getAttribute("aria-valuenow") ?? "50");
    if (e.key === "ArrowLeft") setSplit(now - 5);
    else if (e.key === "ArrowRight") setSplit(now + 5);
    else return;
    e.preventDefault();
  });

  // nudge: don't lose work on a shared chromebook
  window.addEventListener("beforeunload", (e) => {
    if (dirty.size) flush();
    if (editedThisSession && project && project.updated > (project.lastExport ?? 0)) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  $("toasts").setAttribute("aria-live", "polite");
}

function weeklyNudge() {
  const week = 7 * 24 * 3600 * 1000;
  const now = Date.now();
  if (project.updated - project.created < 60_000) return; // nothing much written yet
  if (now - (project.lastExport ?? project.created) < week || now - (project.lastNudge ?? 0) < week) return;
  project.lastNudge = now;
  store.putProject(project).catch(() => {});
  toast("school chromebooks can wipe saved stuff. back up your site?", {
    sticky: true,
    actions: [{ label: "download", run: download }],
  });
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;
  let reloading = false;
  let asked = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!asked || reloading) return;
    reloading = true;
    location.reload();
  });
  const prompt = (w: ServiceWorker) =>
    toast("update available, refresh to get it", {
      sticky: true,
      actions: [{ label: "refresh", run: () => ((asked = true), flush().then(() => w.postMessage("skip-waiting"))) }],
    });
  navigator.serviceWorker
    .register("./sw.js")
    .then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) prompt(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        w?.addEventListener("statechange", () => {
          if (w.state === "installed" && navigator.serviceWorker.controller) prompt(w);
        });
      });
      setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
    })
    .catch(() => {});
}

// ---------- boot ----------

async function boot() {
  setTheme(prefs.get<"dark" | "light">("theme", "dark"));
  setSplit(prefs.get("split", 50));
  setFilesOpen(prefs.get("files", true));
  bindUi();
  await initStorage();
  if (storageWarning) toast(storageWarning, { sticky: true });

  const all = await store.listProjects().catch(() => [] as Project[]);
  const last = prefs.get<string | null>("project", null);
  const pick = all.find((p) => p.id === last) ?? all.sort((a, b) => b.updated - a.updated)[0];
  if (pick) await switchProject(pick.id);
  else {
    await createProject("my site", { ...BLANK });
    view.focus();
  }
  weeklyNudge();
  setInterval(() => snapshot("autosave every 5 minutes", true), 5 * 60 * 1000);
  setInterval(() => {
    if (!$("panel-time").hidden) renderTime();
  }, 60_000);
  registerServiceWorker();
}

boot();
