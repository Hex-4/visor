// a forgiving html tag scanner with source positions. it doesn't build a dom, it just walks
// the tags the kid actually typed so the checker and the squiggles can point at real lines.

import { OPTIONAL_CLOSE, VOID_TAGS, TAGS, closest, isKnownTag } from "./data";

export interface Attr {
  name: string;
  value: string | null;
  from: number;
  to: number;
  valueFrom: number;
  valueTo: number;
}

export interface Tag {
  name: string;
  close: boolean;
  from: number;
  to: number;
  nameFrom: number;
  nameTo: number;
  attrs: Attr[];
}

export interface RawBlock {
  name: string; // style | script | textarea | title
  openFrom: number;
  contentFrom: number;
  contentTo: number;
  closeTo: number; // end of </name>, or content end if unclosed
}

export interface HtmlProblem {
  from: number;
  to: number;
  severity: "error" | "warning";
  message: string;
}

export interface HtmlScan {
  tags: Tag[];
  raw: RawBlock[];
}

const RAW = new Set(["script", "style", "textarea", "title"]);

export function scanHtml(src: string): HtmlScan {
  const tags: Tag[] = [];
  const raw: RawBlock[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src[lt + 1] === "!" || src[lt + 1] === "?") {
      const end = src.indexOf(">", lt);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const close = src[lt + 1] === "/";
    const nameFrom = lt + (close ? 2 : 1);
    const nm = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(src.slice(nameFrom, nameFrom + 40));
    if (!nm) {
      i = lt + 1;
      continue;
    }
    const name = nm[0].toLowerCase();
    const nameTo = nameFrom + nm[0].length;
    // attributes
    const attrs: Attr[] = [];
    let j = nameTo;
    const attrRe = /\s*([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"?|'([^']*)'?|([^\s>]+)))?/y;
    while (j < n) {
      while (j < n && /\s/.test(src[j])) j++;
      if (src[j] === ">" || src[j] === "<") break;
      if (src[j] === "/" ) { j++; continue; }
      attrRe.lastIndex = j;
      const m = attrRe.exec(src);
      if (!m || m[0].length === 0) { j++; continue; }
      const aFrom = m.index + (m[0].length - m[0].trimStart().length);
      const value = m[2] ?? m[3] ?? m[4] ?? null;
      let valueFrom = -1;
      if (value !== null) {
        const eq = src.indexOf("=", aFrom + m[1].length);
        valueFrom = eq + 1;
        while (/\s/.test(src[valueFrom])) valueFrom++;
        if (src[valueFrom] === '"' || src[valueFrom] === "'") valueFrom++;
      }
      attrs.push({
        name: m[1].toLowerCase(),
        value,
        from: aFrom,
        to: m.index + m[0].length,
        valueFrom,
        valueTo: valueFrom + (value?.length ?? 0),
      });
      j = m.index + m[0].length;
    }
    const to = src[j] === ">" ? j + 1 : j;
    tags.push({ name, close, from: lt, to, nameFrom, nameTo, attrs });
    i = to;
    if (!close && RAW.has(name)) {
      const re = new RegExp(`</${name}\\s*>`, "ig");
      re.lastIndex = to;
      const m = re.exec(src);
      const contentTo = m ? m.index : n;
      raw.push({ name, openFrom: lt, contentFrom: to, contentTo, closeTo: m ? m.index + m[0].length : n });
      if (m) {
        tags.push({ name, close: true, from: m.index, to: m.index + m[0].length, nameFrom: m.index + 2, nameTo: m.index + 2 + name.length, attrs: [] });
        i = m.index + m[0].length;
      } else i = n;
    }
  }
  return { tags, raw };
}

export function htmlProblems(src: string): HtmlProblem[] {
  const { tags } = scanHtml(src);
  const out: HtmlProblem[] = [];
  const stack: Tag[] = [];
  const names = Object.keys(TAGS);
  for (const t of tags) {
    if (!isKnownTag(t.name)) {
      const guess = closest(t.name, names);
      out.push({
        from: t.nameFrom,
        to: t.nameTo,
        severity: "error",
        message: guess ? `hmm, <${t.name}> isn't a tag. did you mean <${guess}>?` : `hmm, <${t.name}> isn't a tag the browser knows`,
      });
    }
    if (t.to <= t.nameTo || src[t.to - 1] !== ">") {
      out.push({ from: t.from, to: t.nameTo, severity: "error", message: `this <${t.close ? "/" : ""}${t.name} tag is missing its >` });
    }
    if (!t.close) {
      if (t.name === "img") {
        const s = t.attrs.find((a) => a.name === "src");
        if (!s || !s.value) out.push({ from: t.from, to: t.to, severity: "warning", message: "this image needs a src, like src=\"https://…\"" });
        else if (!/^https:\/\//i.test(s.value.trim()))
          out.push({
            from: s.valueFrom,
            to: Math.max(s.valueTo, s.valueFrom + 1),
            severity: "warning",
            message: "image links should be a full address starting with https:// (right-click an image online → copy image address)",
          });
      }
      if (!VOID_TAGS.has(t.name) && !src.slice(t.from, t.to).endsWith("/>")) stack.push(t);
      continue;
    }
    if (VOID_TAGS.has(t.name)) {
      out.push({ from: t.from, to: t.to, severity: "warning", message: `<${t.name}> doesn't need a closing tag, you can delete this` });
      continue;
    }
    const idx = stack.map((s) => s.name).lastIndexOf(t.name);
    if (idx < 0) {
      const top = stack[stack.length - 1];
      out.push({
        from: t.from,
        to: t.to,
        severity: "error",
        message: top
          ? `this </${t.name}> doesn't match anything open. the last open tag is <${top.name}>, so maybe you meant </${top.name}>?`
          : `this </${t.name}> doesn't have an opening <${t.name}> before it`,
      });
      continue;
    }
    // everything opened after the match and never closed
    for (const open of stack.splice(idx).slice(1)) {
      if (OPTIONAL_CLOSE.has(open.name)) continue;
      out.push({
        from: open.from,
        to: open.to,
        severity: "error",
        message: `this <${open.name}> never gets closed. add </${open.name}> before the </${t.name}> on line ${lineOf(src, t.from)}`,
      });
    }
  }
  for (const open of stack) {
    if (OPTIONAL_CLOSE.has(open.name)) continue;
    out.push({ from: open.from, to: open.to, severity: "error", message: `this <${open.name}> never gets closed. add </${open.name}> after its content` });
  }
  return out;
}

export function lineOf(src: string, pos: number): number {
  let line = 1;
  for (let i = 0; i < pos && i < src.length; i++) if (src[i] === "\n") line++;
  return line;
}
