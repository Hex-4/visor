// sample sites for the checker. each one is a whole tiny project.

import type { Files, TextSample } from "../src/checker";

const head = (extra = "") => `<!DOCTYPE html>
<html>
  <head>
    <title>test</title>
    <link rel="stylesheet" href="style.css">${extra}
  </head>`;

/** passes every rule */
export const good: Files = {
  "index.html": `${head()}
  <body>
    <h1>my cat</h1>
    <p>she is <a href="about.html">very good</a>.</p>
    <img src="https://example.com/cat.png" alt="cat">
  </body>
</html>`,
  "about.html": `${head()}<body><p>about</p></body></html>`,
  "style.css": `body {\n  color: #222;\n  background-color: white;\n}\n`,
};

export const readableSamples: TextSample[] = [
  { text: "my cat", fontSize: 32, color: "rgb(34, 34, 34)", background: "rgb(255, 255, 255)" },
  { text: "she is ", fontSize: 16, color: "rgb(34, 34, 34)", background: "rgb(255, 255, 255)" },
];

export const withScript: Files = { ...good, "about.html": `${head()}<body><p>hi</p>\n<script>alert(1)</script></body></html>` };
export const withOnclick: Files = { ...good, "index.html": good["index.html"].replace("<h1>", `<h1 onclick="x()">`) };
export const withJsUrl: Files = { ...good, "index.html": good["index.html"].replace(`href="about.html"`, `href="javascript:alert(1)"`) };
/** the word "script" in text and a commented-out script shouldn't count */
export const scriptInText: Files = { ...good, "index.html": good["index.html"].replace("<h1>my cat</h1>", "<h1>my script about onclick= stuff</h1><!-- <script>x</script> -->") };

export const styleTag: Files = { ...good, "index.html": good["index.html"].replace("</head>", "<style>h1 { color: red; }</style>\n  </head>") };
export const styleAttr: Files = { ...good, "index.html": good["index.html"].replace("<h1>", `<h1 style="color: red">`) };
export const notLinked: Files = { ...good, "index.html": good["index.html"].replace(`<link rel="stylesheet" href="style.css">`, "") };
export const linkedMissingFile: Files = { ...good, "index.html": good["index.html"].replace(`href="style.css"`, `href="styles.css"`) };

/** h1 + p + a = 3 tags, no css props → 3 features */
export const fewFeatures: Files = {
  "index.html": `<html><head><title>x</title><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><h1>a</h1><p>b <a href="x">c</a></p></body></html>`,
  "style.css": ``,
};
/** 3 tags + 2 props = exactly 5 */
export const fiveFeatures: Files = { ...fewFeatures, "style.css": `h1 { color: red; padding: 4px; }` };
/** repeated tags and repeated props count once; unknown props don't count */
export const repeats: Files = {
  ...fewFeatures,
  "index.html": fewFeatures["index.html"].replace("<h1>a</h1>", "<h1>a</h1><h1>b</h1><p>q</p>"),
  "style.css": `h1 { color: red; } p { color: blue; colour: green; }`,
};

export const emptyCss: Files = { ...good, "style.css": "/* nothing yet */\n" };
/** css only inside a file no page links */
export const unlinkedCss: Files = {
  ...notLinked,
  "about.html": notLinked["about.html"].replace(`<link rel="stylesheet" href="style.css">`, ""),
};

export const noImage: Files = { ...good, "index.html": good["index.html"].replace(/<img[^>]*>/, "") };
export const httpImage: Files = { ...good, "index.html": good["index.html"].replace("https://example.com", "http://example.com") };
export const relativeImage: Files = { ...good, "index.html": good["index.html"].replace("https://example.com/cat.png", "cat.png") };
/** an image on a second page still counts */
export const imageOnOtherPage: Files = {
  ...noImage,
  "about.html": `${head()}<body><img src="https://example.com/x.png" alt="x"></body></html>`,
};
