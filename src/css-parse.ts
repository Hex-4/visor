// a small forgiving css scanner. it finds declarations and the mistakes beginners make,
// with positions so the editor can squiggle them.

export interface Decl {
  prop: string;
  value: string;
  from: number; // start of the property name
  to: number; // end of the value
}

export interface CssProblem {
  from: number;
  to: number;
  message: string;
  kind: "missing-semicolon" | "missing-brace" | "extra-brace" | "missing-colon" | "missing-value";
}

export interface CssParse {
  decls: Decl[];
  problems: CssProblem[];
}

const RULE_BLOCK_AT = /^@(media|supports|container|layer|document|-?\w*-?keyframes|keyframes|scope|starting-style)\b/i;

export function parseCss(src: string, offset = 0): CssParse {
  const decls: Decl[] = [];
  const problems: CssProblem[] = [];
  let i = 0;
  const n = src.length;

  // read until one of the stop chars at paren depth 0, skipping strings and comments
  function scan(stops: string): number {
    let depth = 0;
    while (i < n) {
      const c = src[i];
      if (c === "/" && src[i + 1] === "*") {
        const end = src.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
        continue;
      }
      if (c === '"' || c === "'") {
        i++;
        while (i < n && src[i] !== c && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
        i++;
        continue;
      }
      if (c === "(") depth++;
      else if (c === ")") depth = Math.max(0, depth - 1);
      else if (depth === 0 && stops.includes(c)) return i;
      i++;
    }
    return n;
  }

  function stripComments(s: string) {
    return s.replace(/\/\*[\s\S]*?(\*\/|$)/g, (m) => " ".repeat(m.length));
  }

  function declaration(start: number, end: number) {
    const raw = stripComments(src.slice(start, end));
    if (!raw.trim()) return;
    const colon = raw.indexOf(":");
    const lead = raw.length - raw.trimStart().length;
    if (colon < 0) {
      problems.push({
        from: offset + start + lead,
        to: offset + start + raw.trimEnd().length,
        kind: "missing-colon",
        message: "this needs a : between the property and its value, like color: pink;",
      });
      return;
    }
    // missing ; shows up as a second "name:" on a later line inside the value
    const after = raw.slice(colon + 1);
    const m = /\n([ \t]*)(-?[a-zA-Z][\w-]*)[ \t]*:/.exec(after);
    if (m) {
      const nl = colon + 1 + m.index; // index of the newline in raw
      const lineEnd = start + raw.slice(0, nl).trimEnd().length;
      problems.push({
        from: offset + Math.max(start, lineEnd - 1),
        to: offset + lineEnd,
        kind: "missing-semicolon",
        message: "looks like a ; is missing at the end of this line",
      });
      declaration(start, start + nl);
      declaration(start + nl + 1, end);
      return;
    }
    const prop = raw.slice(lead, colon).trim().toLowerCase();
    const value = raw.slice(colon + 1).trim();
    const from = offset + start + lead;
    const to = offset + start + raw.trimEnd().length;
    if (!value) {
      problems.push({ from, to, kind: "missing-value", message: `${prop} needs a value after the :` });
      return;
    }
    decls.push({ prop, value, from, to });
  }

  // returns true if the block was closed with }
  function block(mode: "rules" | "decls", openAt: number): boolean {
    while (i < n) {
      const start = i;
      if (mode === "rules") {
        const stop = scan("{};");
        const prelude = src.slice(start, stop).trim();
        if (stop >= n) {
          if (prelude && openAt < 0) {
            problems.push({
              from: offset + start + (src.slice(start).length - src.slice(start).trimStart().length),
              to: offset + n,
              kind: "missing-brace",
              message: "this selector needs a { … } block after it",
            });
          }
          break;
        }
        const c = src[stop];
        i = stop + 1;
        if (c === ";") continue; // @import, @charset
        if (c === "}") {
          if (openAt >= 0) return true;
          problems.push({ from: offset + stop, to: offset + stop + 1, kind: "extra-brace", message: "this } doesn't have a matching {" });
          continue;
        }
        const child = RULE_BLOCK_AT.test(prelude) ? "rules" : "decls";
        if (!block(child, stop)) {
          problems.push({ from: offset + stop, to: offset + stop + 1, kind: "missing-brace", message: "this { never gets a matching } (add one at the end of the rule)" });
          return false;
        }
      } else {
        const stop = scan("{};");
        if (stop < n && src[stop] === "{") {
          // nested rule
          i = stop + 1;
          if (!block("decls", stop)) {
            problems.push({ from: offset + stop, to: offset + stop + 1, kind: "missing-brace", message: "this { never gets a matching } (add one at the end of the rule)" });
            return false;
          }
          continue;
        }
        declaration(start, stop);
        i = stop + 1;
        if (stop >= n) return false;
        if (src[stop] === "}") return true;
      }
    }
    return openAt < 0;
  }

  block("rules", -1);
  return { decls, problems };
}
