// the starting files for a new project, plus the skeleton for new pages.

import type { Files } from "./checker";

const page = (title: string, body: string) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title}</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
${body}
  </body>
</html>
`;

export const BLANK: Files = {
  "index.html": page("my site", "    <h1>hello world</h1>\n"),
  "style.css": `body {\n  font-family: sans-serif;\n}\n`,
};

export const NEW_PAGE = (name: string) => page(name.replace(/\.html$/, ""), `    <h1>${name.replace(/\.html$/, "")}</h1>\n    <p><a href="index.html">back home</a></p>\n`);
