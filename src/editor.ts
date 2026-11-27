// codemirror 6 setup: html/css modes, name-only completion, friendly squiggles,
// hover docs, inline colour swatches, and a font-size control for the projector.

import { autocompletion, closeBrackets, closeBracketsKeymap, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { bracketMatching, foldGutter, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import { Compartment, EditorState, type Extension, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration, type DecorationSet, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter,
  hoverTooltip, keymap, lineNumbers, ViewPlugin, type ViewUpdate, WidgetType,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { parseCss } from "./css-parse";
import { closest, isKnownProp, mdnProp, mdnTag, PROP_TYPOS, PROPS, searchUrl, TAGS, w3Prop, w3Tag } from "./data";
import { htmlProblems, scanHtml } from "./html-scan";

// ---------- completion: names only, from the bundled lists ----------

const tagOptions = Object.keys(TAGS).filter((x) => x !== "script").map((label) => ({ label, type: "type", info: TAGS[label] }));
const propOptions = Object.keys(PROPS).map((label) => ({ label, type: "property", info: PROPS[label] }));

function insideCssBlock(doc: string, pos: number): boolean {
  let depth = 0;
  for (let i = 0; i < pos; i++) {
    if (doc[i] === "{") depth++;
    else if (doc[i] === "}") depth = Math.max(0, depth - 1);
  }
  return depth > 0;
}

function cssPropCompletion(ctx: CompletionContext, text: string, offset: number): CompletionResult | null {
  const word = ctx.matchBefore(/[a-z-]*/);
  if (!word) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  // only at the start of a declaration: nothing but a { or ; before the word on this line
  if (!/(^|[{;])\s*[a-z-]*$/.test(before)) return null;
  if (!insideCssBlock(text, ctx.pos - offset)) return null;
  if (word.from === word.to && !ctx.explicit) return null;
  return { from: word.from, options: propOptions, validFor: /^[a-z-]*$/ };
}

function nameCompletion(lang: "html" | "css") {
  return (ctx: CompletionContext): CompletionResult | null => {
    const doc = ctx.state.doc.toString();
    if (lang === "css") return cssPropCompletion(ctx, doc, 0);
    const tag = ctx.matchBefore(/<\/?[a-zA-Z0-9]*/);
    if (tag) return { from: tag.from + (tag.text.startsWith("</") ? 2 : 1), options: tagOptions, validFor: /^[a-zA-Z0-9]*$/ };
    // property names inside a <style> block
    const style = scanHtml(doc).raw.find((r) => r.name === "style" && r.contentFrom <= ctx.pos && ctx.pos <= r.contentTo);
    if (style) return cssPropCompletion(ctx, doc.slice(style.contentFrom, style.contentTo), style.contentFrom);
    return null;
  };
}

// ---------- squiggles ----------

function cssDiagnostics(src: string, offset: number): Diagnostic[] {
  const { decls, problems } = parseCss(src, offset);
  const out: Diagnostic[] = problems.map((p) => ({ from: p.from, to: Math.max(p.to, p.from + 1), severity: "error", message: p.message }));
  for (const d of decls) {
    if (isKnownProp(d.prop)) continue;
    const fix = PROP_TYPOS[d.prop] ?? closest(d.prop, Object.keys(PROPS));
    out.push({
      from: d.from,
      to: d.from + d.prop.length,
      severity: "warning",
      message: fix ? `the browser doesn't know "${d.prop}". try ${fix} instead (${d.prop} → ${fix})` : `the browser doesn't know the property "${d.prop}", so it'll skip it`,
    });
  }
  return out;
}

export function diagnosticsFor(path: string, src: string): Diagnostic[] {
  if (path.endsWith(".css")) return cssDiagnostics(src, 0);
  const out: Diagnostic[] = htmlProblems(src).map((p) => ({ ...p, to: Math.max(p.to, p.from + 1) }));
  for (const r of scanHtml(src).raw) {
    if (r.name === "style") out.push(...cssDiagnostics(src.slice(r.contentFrom, r.contentTo), r.contentFrom));
    if (r.name === "script") out.push({ from: r.openFrom, to: r.contentFrom, severity: "error", message: "boba drops is html + css only, so scripts won't run here. remove this <script>." });
  }
  for (const tg of scanHtml(src).tags)
    for (const a of tg.attrs)
      if (/^on[a-z]+$/.test(a.name)) out.push({ from: a.from, to: a.to, severity: "error", message: `${a.name}= is javascript, which boba drops doesn't allow. remove it.` });
  return out.sort((a, b) => a.from - b.from);
}

// ---------- hover docs ----------

function docTooltip(kind: "tag" | "prop", name: string) {
  return () => {
    const dom = document.createElement("div");
    dom.className = "doc-tip";
    const desc = kind === "tag" ? TAGS[name] : PROPS[name];
    const title = document.createElement("div");
    title.className = "doc-name";
    title.textContent = kind === "tag" ? `<${name}>` : name;
    const p = document.createElement("div");
    p.textContent = desc;
    const links = document.createElement("div");
    links.className = "doc-links";
    const mk = (label: string, href: string) => {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = label;
      links.append(a);
    };
    mk("mdn", kind === "tag" ? mdnTag(name) : mdnProp(name));
    mk("w3schools", kind === "tag" ? w3Tag(name) : w3Prop());
    mk("search this ↗", searchUrl(kind === "tag" ? `html ${name} tag mdn` : `css ${name} mdn`));
    dom.append(title, p, links);
    return { dom };
  };
}

function hoverDocs(lang: "html" | "css") {
  return hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    const text = line.text;
    let s = pos - line.from;
    let e = s;
    while (s > 0 && /[\w-]/.test(text[s - 1])) s--;
    while (e < text.length && /[\w-]/.test(text[e])) e++;
    if (s === e) return null;
    const word = text.slice(s, e).toLowerCase();
    const before = text.slice(0, s);
    const after = text.slice(e);
    let kind: "tag" | "prop" | null = null;
    if (lang === "html" && /<\/?$/.test(before) && word in TAGS) kind = "tag";
    else if (/^\s*:/.test(after) && word in PROPS && (lang === "css" || !/<[^>]*$/.test(before))) kind = "prop";
    if (!kind) return null;
    return { pos: line.from + s, end: line.from + e, above: true, create: docTooltip(kind, word) };
  });
}

// ---------- colour swatches (click one to open a picker that edits the value in place) ----------

const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)|\b[a-zA-Z]{3,20}\b/g;
const NOT_COLORS = new Set(["inherit", "initial", "unset", "revert", "currentcolor", "transparent", "none", "auto", "solid", "dashed", "dotted", "double", "bold", "normal", "italic", "center", "left", "right", "url", "important"]);

function toHex(color: string): string | null {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#000";
  ctx.fillStyle = color;
  const v = ctx.fillStyle;
  if (v.startsWith("#")) return v;
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v);
  return m ? "#" + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, "0")).join("") : null;
}

class Swatch extends WidgetType {
  constructor(readonly color: string, readonly from: number, readonly to: number) {
    super();
  }
  eq(o: Swatch) {
    return o.color === this.color && o.from === this.from && o.to === this.to;
  }
  toDOM(view: EditorView) {
    const b = document.createElement("button");
    b.className = "swatch";
    b.style.background = this.color;
    b.type = "button";
    b.title = "pick a colour";
    b.setAttribute("aria-label", `pick a colour to replace ${this.color}`);
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => openPicker(view, this.from, this.to, this.color, b));
    return b;
  }
  ignoreEvent() {
    return true;
  }
}

function openPicker(view: EditorView, from: number, to: number, color: string, anchor: HTMLElement) {
  const input = document.createElement("input");
  input.type = "color";
  input.value = toHex(color) ?? "#000000";
  input.className = "picker-input";
  const r = anchor.getBoundingClientRect();
  Object.assign(input.style, { position: "fixed", left: r.left + "px", top: r.bottom + "px" });
  document.body.append(input);
  let end = to;
  input.addEventListener("input", () => {
    view.dispatch({ changes: { from, to: end, insert: input.value } });
    end = from + input.value.length;
  });
  const done = () => input.remove();
  input.addEventListener("change", done);
  input.addEventListener("blur", done);
  input.focus();
  input.showPicker?.();
  input.click();
}

function colorDecorations(lang: "html" | "css") {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
      }
      build(view: EditorView) {
        const b = new RangeSetBuilder<Decoration>();
        const doc = view.state.doc.toString();
        const cssRanges =
          lang === "css" ? [[0, doc.length]] : scanHtml(doc).raw.filter((r) => r.name === "style").map((r) => [r.contentFrom, r.contentTo]);
        for (const { from, to } of view.visibleRanges) {
          for (const [cf, ct] of cssRanges) {
            const s = Math.max(from, cf);
            const e = Math.min(to, ct);
            if (s >= e) continue;
            for (const d of parseCss(doc.slice(cf, ct), cf).decls) {
              if (d.to < s || d.from > e) continue;
              const vStart = doc.indexOf(":", d.from) + 1;
              const value = doc.slice(vStart, d.to);
              COLOR_RE.lastIndex = 0;
              let m: RegExpExecArray | null;
              while ((m = COLOR_RE.exec(value))) {
                const word = m[0];
                if (NOT_COLORS.has(word.toLowerCase()) || !CSS.supports("color", word)) continue;
                const at = vStart + m.index;
                b.add(at, at, Decoration.widget({ widget: new Swatch(word, at, at + word.length), side: -1 }));
              }
            }
          }
        }
        return b.finish();
      }
    },
    { decorations: (v) => v.decorations },
  );
}

// ---------- look ----------

const highlight = HighlightStyle.define([
  { tag: [t.tagName, t.angleBracket], color: "var(--syn-tag)" },
  { tag: t.attributeName, color: "var(--syn-attr)" },
  { tag: [t.attributeValue, t.string], color: "var(--syn-string)" },
  { tag: t.comment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [t.propertyName], color: "var(--syn-prop)" },
  { tag: [t.number, t.unit, t.color, t.atom, t.keyword], color: "var(--syn-value)" },
  { tag: [t.className, t.labelName, t.definitionKeyword], color: "var(--syn-selector)" },
  { tag: t.invalid, color: "var(--fail)" },
]);

const baseTheme = EditorView.theme({
  "&": { height: "100%", background: "var(--bg-editor)", color: "var(--text)" },
  ".cm-content": { caretColor: "var(--accent)", fontFamily: "var(--mono)" },
  ".cm-gutters": { background: "var(--bg-editor)", color: "var(--muted)", border: "none" },
  // see-through, so the selection layer underneath still shows on the cursor's line
  ".cm-activeLine": { background: "var(--active-line)" },
  ".cm-activeLineGutter": { background: "var(--line)", color: "var(--text)" },
  "&.cm-focused .cm-cursor": { borderLeftColor: "var(--accent)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { background: "var(--selection) !important" },
  ".cm-tooltip": { background: "var(--bg-panel)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: "6px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { background: "var(--accent)", color: "var(--bg)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-matchingBracket": { background: "var(--selection)", outline: "1px solid var(--accent)" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--fail)", textUnderlineOffset: "3px" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--warn)", textUnderlineOffset: "3px" },
  ".cm-diagnostic": { fontFamily: "var(--mono)", padding: "6px 10px" },
});

export const fontSize = new Compartment();
export const fontTheme = (px: number) => EditorView.theme({ "&": { fontSize: px + "px" } });

export function extensionsFor(path: string, onChange: (text: string) => void, size: number): Extension[] {
  const lang = path.endsWith(".css") ? "css" : "html";
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    foldGutter(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    lang === "css" ? css() : html({ autoCloseTags: true }),
    autocompletion({ override: [nameCompletion(lang)], icons: false }),
    linter((view) => diagnosticsFor(path, view.state.doc.toString()), { delay: 400 }),
    lintGutter(),
    hoverDocs(lang),
    colorDecorations(lang),
    syntaxHighlighting(highlight),
    baseTheme,
    fontSize.of(fontTheme(size)),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": `code editor for ${path}` }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc.toString());
    }),
  ];
}

export function makeState(path: string, text: string, onChange: (text: string) => void, size: number) {
  return EditorState.create({ doc: text, extensions: extensionsFor(path, onChange, size) });
}
