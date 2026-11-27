// the preview pipeline. pure string-in, string-out so it can be unit-tested without a browser.
// 1. take the page  2. swap project <link> css for <style>  3. strip scripts + on*=  4. hand back srcdoc

import { projectPath, type Files } from "./checker";
import { scanHtml } from "./html-scan";

/** swap <link rel=stylesheet href="x.css"> for that file's contents, and strip every script */
export function buildSrcdoc(files: Files, page: string): string {
  const src = files[page] ?? `<p style="font-family:monospace">can't find ${escapeHtml(page)}</p>`;
  const scan = scanHtml(src);
  const edits: { from: number; to: number; text: string }[] = [];

  for (const t of scan.tags) {
    if (t.name === "script") {
      // the open tag sits in raw[], handled below; drop stray closing tags too
      if (t.close) edits.push({ from: t.from, to: t.to, text: "" });
      continue;
    }
    if (t.close) continue;
    if (t.name === "link") {
      const rel = t.attrs.find((a) => a.name === "rel")?.value?.toLowerCase() ?? "";
      const href = t.attrs.find((a) => a.name === "href")?.value;
      const p = href ? projectPath(href, files) : null;
      if (rel.split(/\s+/).includes("stylesheet") && p?.endsWith(".css")) {
        edits.push({ from: t.from, to: t.to, text: `<style data-from="${escapeHtml(p)}">\n${files[p].replace(/<\/style/gi, "<\\/style")}\n</style>` });
        continue;
      }
    }
    // strip on*= handlers and javascript: urls
    for (const a of t.attrs) {
      if (/^on/i.test(a.name) || (a.value && /^\s*javascript:/i.test(a.value))) edits.push({ from: a.from, to: a.to, text: "" });
      if (a.name === "srcdoc") edits.push({ from: a.from, to: a.to, text: "" });
    }
    if (t.name === "meta" && t.attrs.some((a) => a.name === "http-equiv" && /refresh/i.test(a.value ?? ""))) edits.push({ from: t.from, to: t.to, text: "" });
  }
  // whole script blocks go; drop any smaller edit inside one (like the script's own closing tag)
  const scripts = scan.raw.filter((r) => r.name === "script").map((r) => ({ from: r.openFrom, to: r.closeTo, text: "" }));
  const kept = [...scripts, ...edits.filter((e) => !scripts.some((s) => s.from <= e.from && e.to <= s.to))];

  // apply back to front so earlier positions stay valid
  kept.sort((a, b) => b.from - a.from);
  let out = src;
  for (const e of kept) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  // links default to the parent page; the parent catches clicks on project links
  const base = `<base target="_blank">`;
  out = /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, (m) => m + base) : base + out;
  return out;
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** where a click on an <a href> in the preview should go */
export function resolveLink(href: string, files: Files): { kind: "page"; path: string; hash: string } | { kind: "hash"; hash: string } | { kind: "external"; url: string } | { kind: "missing"; path: string } {
  const h = href.trim();
  if (h.startsWith("#")) return { kind: "hash", hash: h.slice(1) };
  if (/^(https?:|mailto:|tel:)/i.test(h) || h.startsWith("//")) return { kind: "external", url: h.startsWith("//") ? "https:" + h : h };
  const hash = h.includes("#") ? h.slice(h.indexOf("#") + 1) : "";
  const p = projectPath(h, files);
  if (p) return { kind: "page", path: p, hash };
  return { kind: "missing", path: h.split("#")[0].replace(/^\.?\//, "") };
}
