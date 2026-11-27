// project <-> .zip, laid out exactly like the github pages repo (index.html at the root).

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { Files } from "./checker";

export function zipProject(files: Files): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [path, text] of Object.entries(files)) entries[path] = strToU8(text);
  return zipSync(entries, { level: 6 });
}

const OK = /\.(html?|css)$/i;

/** read a zip back. if everything sits inside one folder (github "download zip"), strip it. */
export function unzipProject(data: Uint8Array): Files {
  const raw = unzipSync(data, { filter: (f) => OK.test(f.name) && !f.name.startsWith("__MACOSX/") && !/(^|\/)\./.test(f.name) });
  const paths = Object.keys(raw);
  const tops = new Set(paths.map((p) => (p.includes("/") ? p.split("/")[0] : "")));
  const strip = tops.size === 1 && !tops.has("") ? [...tops][0] + "/" : "";
  const out: Files = {};
  for (const p of paths) out[normalisePath(p.slice(strip.length))] = strFromU8(raw[p]);
  return out;
}

export function normalisePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\.htm$/i, ".html");
}
