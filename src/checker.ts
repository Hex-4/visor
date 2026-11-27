// the boba drops self-check. a pure function: project files (+ what the preview measured)
// in, a list of rule results out. it never blocks anything, it just tells you.

import { parseCss } from "./css-parse";
import { isKnownProp } from "./data";
import { scanHtml, lineOf } from "./html-scan";

export type Files = Record<string, string>;
export type Status = "pass" | "warn" | "fail" | "info";

export interface RuleResult {
  id: "html-css-only" | "separate-css" | "features" | "css-feature" | "image" | "readable" | "hand-written";
  label: string;
  status: Status;
  message: string;
  file?: string;
  line?: number;
  features?: string[];
  fixable?: boolean;
}

/** one bit of visible text the preview measured */
export interface TextSample {
  text: string;
  fontSize: number; // px
  color: string; // computed rgb()/rgba()
  background: string | null; // computed effective background, null when it's an image we can't measure
}

/** the leader's rule, not on the public requirements page, so it warns instead of failing */
export const SEPARATE_CSS_SEVERITY: Status = "warn";

const NOT_FEATURES = new Set(["html", "head", "body", "meta", "link", "title"]);

export const htmlFiles = (files: Files) => Object.keys(files).filter((f) => f.endsWith(".html")).sort();
export const cssFiles = (files: Files) => Object.keys(files).filter((f) => f.endsWith(".css")).sort();

/** normalise an href/src from a page to a project path, or null if it points elsewhere */
export function projectPath(href: string, files: Files): string | null {
  const h = href.trim().split("#")[0].split("?")[0];
  if (!h || /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith("//")) return null;
  let p = h.replace(/^\.?\//, "");
  try {
    p = decodeURIComponent(p);
  } catch {}
  if (p === "" ) p = "index.html";
  if (p.endsWith("/")) p += "index.html";
  return p in files ? p : null;
}

/** project css files that a page links with <link rel=stylesheet> */
export function linkedCss(html: string, files: Files): string[] {
  const out: string[] = [];
  for (const t of scanHtml(html).tags) {
    if (t.close || t.name !== "link") continue;
    const rel = t.attrs.find((a) => a.name === "rel")?.value?.toLowerCase() ?? "";
    const href = t.attrs.find((a) => a.name === "href")?.value;
    if (!href || !rel.split(/\s+/).includes("stylesheet")) continue;
    const p = projectPath(href, files);
    if (p && p.endsWith(".css")) out.push(p);
  }
  return out;
}

// --- colour maths (wcag) ---

export function parseRgb(c: string): [number, number, number, number] | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i.exec(c);
  if (!m) return null;
  let a = m[4] === undefined ? 1 : parseFloat(m[4]);
  if (m[4]?.endsWith("%")) a /= 100;
  return [+m[1], +m[2], +m[3], a];
}

function luminance([r, g, b]: number[]) {
  const ch = (v: number) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

export function contrastRatio(fg: string, bg: string): number | null {
  const f = parseRgb(fg);
  const b = parseRgb(bg);
  if (!f || !b) return null;
  // blend a see-through text colour onto the background
  const mixed = [0, 1, 2].map((k) => f[k] * f[3] + b[k] * (1 - f[3]));
  const l1 = luminance(mixed);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// --- the rules ---

function findLine(files: Files, needle: string): { file: string; line: number } | undefined {
  const t = needle.trim().slice(0, 40);
  if (!t) return;
  for (const f of htmlFiles(files)) {
    const i = files[f].indexOf(t);
    if (i >= 0) return { file: f, line: lineOf(files[f], i) };
  }
}

export function check(files: Files, samples?: TextSample[] | null): RuleResult[] {
  const results: RuleResult[] = [];
  const pages = htmlFiles(files);
  const index = files["index.html"] ?? "";

  // 1. html + css only
  {
    let hit: { file: string; pos: number; what: string } | null = null;
    for (const f of [...pages, ...cssFiles(files)]) {
      const src = files[f];
      if (f.endsWith(".html")) {
        for (const t of scanHtml(src).tags) {
          if (t.close) continue;
          if (t.name === "script") { hit = { file: f, pos: t.from, what: "script" }; break; }
          const ev = t.attrs.find((a) => /^on[a-z]+$/.test(a.name));
          if (ev) { hit = { file: f, pos: ev.from, what: `${ev.name}=` }; break; }
          const js = t.attrs.find((a) => a.value && /^\s*javascript:/i.test(a.value));
          if (js) { hit = { file: f, pos: js.from, what: "javascript: link" }; break; }
        }
      } else {
        const m = /javascript:|expression\s*\(/i.exec(src);
        if (m) hit = { file: f, pos: m.index, what: "javascript" };
      }
      if (hit) break;
    }
    results.push(
      hit
        ? {
            id: "html-css-only", label: "html + css only", status: "fail",
            message: `boba drops is html + css only. remove the ${hit.what} on line ${lineOf(files[hit.file], hit.pos)} of ${hit.file}.`,
            file: hit.file, line: lineOf(files[hit.file], hit.pos),
          }
        : { id: "html-css-only", label: "html + css only", status: "pass", message: "no scripts anywhere, nice" },
    );
  }

  // 2. css in a separate file
  {
    const linked = linkedCss(index, files);
    let inline: { file: string; pos: number; kind: "style tag" | "style attribute" } | null = null;
    for (const f of pages) {
      const scan = scanHtml(files[f]);
      const st = scan.raw.find((r) => r.name === "style");
      if (st) { inline = { file: f, pos: st.openFrom, kind: "style tag" }; break; }
      const attr = scan.tags.flatMap((t) => (t.close ? [] : t.attrs)).find((a) => a.name === "style");
      if (attr) { inline = { file: f, pos: attr.from, kind: "style attribute" }; break; }
    }
    const label = "css in its own file";
    if (!("index.html" in files)) {
      results.push({ id: "separate-css", label, status: SEPARATE_CSS_SEVERITY, message: "you need an index.html, that's the page people see first" });
    } else if (inline) {
      const target = linked[0] ?? "style.css";
      results.push({
        id: "separate-css", label, status: SEPARATE_CSS_SEVERITY,
        message: `move this css into ${target} (the ${inline.kind} on line ${lineOf(files[inline.file], inline.pos)} of ${inline.file})`,
        file: inline.file, line: lineOf(files[inline.file], inline.pos), fixable: true,
      });
    } else if (!linked.length) {
      results.push({
        id: "separate-css", label, status: SEPARATE_CSS_SEVERITY,
        message: 'index.html needs <link rel="stylesheet" href="style.css"> inside <head>',
        file: "index.html",
      });
    } else {
      results.push({ id: "separate-css", label, status: "pass", message: `index.html uses ${linked.join(", ")}` });
    }
  }

  // 3. at least 5 features
  {
    const tags = new Set<string>();
    for (const f of pages) for (const t of scanHtml(files[f]).tags) if (!t.close && !NOT_FEATURES.has(t.name)) tags.add(t.name);
    const props = new Set<string>();
    for (const f of cssFiles(files)) for (const d of parseCss(files[f]).decls) if (isKnownProp(d.prop)) props.add(d.prop);
    const features = [...[...tags].sort().map((t) => `<${t}>`), ...[...props].sort()];
    const n = features.length;
    results.push({
      id: "features", label: "5+ features", status: n >= 5 ? "pass" : "fail",
      message: n >= 5 ? `${n} features! (${tags.size} tags, ${props.size} css properties)` : `${n}/5 features. try adding ${tags.has("a") ? (tags.has("ul") || tags.has("ol") ? "a border or some padding" : "a list") : "a link or a list"}!`,
      features,
    });
  }

  // 4. at least 1 css feature, actually linked
  {
    const linked = new Set(pages.flatMap((p) => linkedCss(files[p], files)));
    const ok = [...linked].some((f) => parseCss(files[f]).decls.some((d) => isKnownProp(d.prop)));
    results.push({
      id: "css-feature", label: "some css", status: ok ? "pass" : "fail",
      message: ok ? "your css is linked and doing stuff" : linked.size ? "your style.css is empty. add a rule like h1 { color: hotpink; }" : "your style.css is empty or not linked",
      file: ok ? undefined : linked.size ? [...linked][0] : "index.html",
    });
  }

  // 5. at least 1 image with a full https url
  {
    let good = false;
    let bad: { file: string; pos: number } | null = null;
    for (const f of pages)
      for (const t of scanHtml(files[f]).tags) {
        if (t.close || t.name !== "img") continue;
        const src = t.attrs.find((a) => a.name === "src");
        if (src?.value && /^https:\/\/\S+/i.test(src.value.trim())) good = true;
        else bad ??= { file: f, pos: t.from };
      }
    results.push(
      good
        ? { id: "image", label: "an image", status: "pass", message: "image spotted" }
        : bad
          ? {
              id: "image", label: "an image", status: "fail",
              message: "your image needs a full link starting with https://. find one online, right-click, copy image address",
              file: bad.file, line: lineOf(files[bad.file], bad.pos),
            }
          : { id: "image", label: "an image", status: "fail", message: "add an image! find one online, right-click, copy image address" },
    );
  }

  // 6. readable
  {
    if (!samples) {
      results.push({ id: "readable", label: "readable", status: "warn", message: "the preview hasn't loaded yet, so this one's waiting" });
    } else {
      const tiny = samples.find((s) => s.fontSize > 0 && s.fontSize < 12);
      const low = samples.find((s) => {
        if (!s.background) return false;
        const r = contrastRatio(s.color, s.background);
        return r !== null && r < 3;
      });
      const bad = tiny ?? low;
      if (bad) {
        const where = findLine(files, bad.text);
        const what = tiny ? `tiny font (${Math.round(tiny.fontSize * 10) / 10}px, try 12px or more)` : `low contrast (${contrastRatio(low!.color, low!.background!)!.toFixed(1)}:1, try 3:1 or more)`;
        results.push({
          id: "readable", label: "readable", status: "fail",
          message: `this text is hard to read: ${what}. "${bad.text.trim().slice(0, 30)}"`,
          ...where,
        });
      } else results.push({ id: "readable", label: "readable", status: "pass", message: "text size and contrast look good on this page" });
    }
  }

  results.push({ id: "hand-written", label: "hand-written", status: "info", message: "no ai, write it yourself. (the tool can't check this one, it's on you!)" });
  return results;
}

export const allPass = (r: RuleResult[]) => r.every((x) => x.status === "pass" || x.status === "info");

// --- "move it for me": cuts inline css into the linked stylesheet. it only moves code the kid wrote. ---

export function moveInlineCss(files: Files, page: string): Files {
  const out = { ...files };
  let html = out[page];
  const target = linkedCss(out["index.html"] ?? html, out)[0] ?? linkedCss(html, out)[0] ?? "style.css";
  let css = out[target] ?? "";
  const moved: string[] = [];
  const edits: { from: number; to: number; text: string }[] = [];
  const scan = scanHtml(html);
  for (const r of scan.raw.filter((r) => r.name === "style")) {
    const body = html.slice(r.contentFrom, r.contentTo).replace(/^\n+|\s+$/g, "");
    if (body.trim()) moved.push(dedent(body));
    // eat the whole line if the <style> block is alone on it
    let from = r.openFrom;
    let to = r.closeTo;
    const ls = html.lastIndexOf("\n", from - 1) + 1;
    if (!html.slice(ls, from).trim() && html[to] === "\n") [from, to] = [ls, to + 1];
    edits.push({ from, to, text: "" });
  }
  let k = 0;
  for (const t of scan.tags) {
    if (t.close) continue;
    const a = t.attrs.find((x) => x.name === "style");
    if (!a) continue;
    const decls = (a.value ?? "").trim();
    let cls = `moved-${t.name}`;
    while (new RegExp(`\\.${cls}\\b`).test(css + moved.join("\n"))) cls = `moved-${t.name}-${++k}`;
    if (decls) moved.push(`.${cls} {\n${decls.split(";").map((d) => d.trim()).filter(Boolean).map((d) => `  ${d};`).join("\n")}\n}`);
    const existing = t.attrs.find((x) => x.name === "class");
    if (existing && existing.value !== null) {
      edits.push({ from: a.from - (html[a.from - 1] === " " ? 1 : 0), to: a.to, text: "" });
      edits.push({ from: existing.valueTo, to: existing.valueTo, text: ` ${cls}` });
    } else {
      edits.push({ from: a.from, to: a.to, text: `class="${cls}"` });
    }
  }
  edits.sort((x, y) => y.from - x.from);
  for (const e of edits) html = html.slice(0, e.from) + e.text + html.slice(e.to);
  // make sure the page actually links the stylesheet
  if (!linkedCss(html, { ...out, [target]: css }).includes(target)) {
    const tag = `<link rel="stylesheet" href="${target}">`;
    html = /<\/head>/i.test(html) ? html.replace(/(\s*)<\/head>/i, `\n    ${tag}$1</head>`) : `${tag}\n${html}`;
  }
  if (moved.length) css = (css.trimEnd() ? css.trimEnd() + "\n\n" : "") + `/* moved from ${page} */\n` + moved.join("\n\n") + "\n";
  out[page] = html;
  out[target] = css;
  return out;
}

function dedent(s: string) {
  const lines = s.split("\n");
  const ind = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length));
  return lines.map((l) => l.slice(ind)).join("\n");
}
