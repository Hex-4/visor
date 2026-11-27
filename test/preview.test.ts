import { describe, expect, it } from "vitest";
import { buildSrcdoc, resolveLink } from "../src/preview";
import { parseCss } from "../src/css-parse";
import { htmlProblems } from "../src/html-scan";
import { unzipProject, zipProject } from "../src/zip";
import { good } from "./fixtures";

describe("preview pipeline", () => {
  it("swaps the project stylesheet link for its contents", () => {
    const out = buildSrcdoc(good, "index.html");
    expect(out).not.toMatch(/<link[^>]*style\.css/);
    expect(out).toContain(good["style.css"]);
  });
  it("leaves external stylesheets alone", () => {
    const files = { ...good, "index.html": good["index.html"].replace("</head>", `<link rel="stylesheet" href="https://fonts.example/a.css"></head>`) };
    expect(buildSrcdoc(files, "index.html")).toContain(`href="https://fonts.example/a.css"`);
  });
  it("can't be broken out of by </style> in a css file", () => {
    const out = buildSrcdoc({ ...good, "style.css": `p{}</style><script>alert(1)</script>` }, "index.html");
    expect(out).not.toContain("</style><script");
  });
  it("strips scripts, on*= handlers, javascript: urls and meta refresh", () => {
    const files = {
      "index.html": `<html><head><meta http-equiv="refresh" content="0;url=x"><script src="a.js"></script></head><body>
<h1 onclick="alert(1)" OnMouseOver='x()'>hi</h1>
<a href="javascript:alert(1)">x</a>
<script>alert(2)</script><SCRIPT type="module">alert(3)</SCRIPT>
<p>the word script and onclick= in text stays</p>
</body></html>`,
    };
    const out = buildSrcdoc(files, "index.html");
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/alert/);
    expect(out).not.toMatch(/<[^>]*\son\w+=/i);
    expect(out).not.toMatch(/http-equiv/);
    expect(out).toMatch(/<h1\s*>hi<\/h1>/);
    expect(out).toContain("the word script and onclick= in text stays");
  });
  it("strips an unclosed script to the end", () => {
    const out = buildSrcdoc({ "index.html": `<p>a</p><script>alert(1)` }, "index.html");
    expect(out).not.toContain("alert");
    expect(out).toContain("<p>a</p>");
  });
});

describe("links", () => {
  it.each([
    ["about.html", { kind: "page", path: "about.html", hash: "" }],
    ["./about.html#top", { kind: "page", path: "about.html", hash: "top" }],
    ["/", { kind: "page", path: "index.html", hash: "" }],
    ["#cats", { kind: "hash", hash: "cats" }],
    ["https://hackclub.com", { kind: "external", url: "https://hackclub.com" }],
    ["//example.com", { kind: "external", url: "https://example.com" }],
    ["gallery.html", { kind: "missing", path: "gallery.html" }],
  ])("%s", (href, want) => {
    expect(resolveLink(href, good)).toEqual(want);
  });
});

describe("friendly errors", () => {
  const msgs = (src: string) => htmlProblems(src).map((p) => p.message);
  it("spots a typo'd tag", () => {
    expect(msgs("<body><imgg src='https://x'></body>")[0]).toContain("did you mean <img>?");
  });
  it("spots an unclosed tag", () => {
    expect(msgs("<body><div><h1>hi</div></body>").join()).toContain("<h1> never gets closed");
  });
  it("spots a stray closing tag", () => {
    expect(msgs("<body><h1>hi</h2></h1></body>").join()).toContain("</h2> doesn't match");
  });
  it("doesn't nag about optional </p> and </li>", () => {
    expect(msgs("<body><ul><li>a<li>b</ul><p>x</body>")).toEqual([]);
  });
  it("finds a missing ; between declarations", () => {
    const p = parseCss("h1 {\n  color: red\n  padding: 4px;\n}");
    expect(p.problems.map((x) => x.kind)).toEqual(["missing-semicolon"]);
    expect(p.decls.map((d) => d.prop)).toEqual(["color", "padding"]);
  });
  it("finds a missing }", () => {
    expect(parseCss("h1 { color: red;\np { color: blue; }").problems.map((x) => x.kind)).toContain("missing-brace");
  });
  it("is fine with media queries, keyframes and urls with ; in them", () => {
    const p = parseCss(`@media (max-width: 600px) { h1 { color: red; } }
@keyframes spin { from { transform: rotate(0); } to { transform: rotate(1turn); } }
body { background: url("data:image/png;base64,AAA"); }`);
    expect(p.problems).toEqual([]);
    expect(p.decls.map((d) => d.prop)).toEqual(["color", "transform", "transform", "background"]);
  });
});

describe("zip", () => {
  it("round-trips the project with index.html at the root", () => {
    expect(unzipProject(zipProject(good))).toEqual(good);
  });
});
