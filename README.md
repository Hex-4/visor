# visor

a static, in-browser html/css editor with a live preview, for building [boba drops](https://boba.hackclub.com/) sites on locked-down school chromebooks. no backend, no accounts, no network calls at runtime, no ai.

## dev

```sh
npm install
npm run dev      # http://localhost:5173
npm test         # checker + preview pipeline tests
npm run build    # static bundle in dist/
```

## deploy

push to `main`. `.github/workflows/pages.yml` tests, builds, checks the 600 kb bundle budget and deploys `dist/` to github pages. in the repo, set settings → pages → source to **github actions**.

## layout

- `src/checker.ts`: the boba drops self-check. a pure function from files (+ measured text styles) to rule results. `SEPARATE_CSS_SEVERITY` sets whether the club's own-css-file rule warns or fails (it warns for now).
- `src/preview.ts`: the preview pipeline (inline project css, strip scripts / `on*=` / `javascript:`), rendered into `<iframe sandbox="allow-same-origin">` with no `allow-scripts`.
- `src/editor.ts`: codemirror 6 setup, with name-only completion, friendly squiggles, hover docs and colour swatches.
- `src/storage.ts`: indexeddb, falling back to localstorage (last 5 snapshots) and then to memory.
- `vite.config.ts`: also generates `sw.js`, which precaches the build for offline use.
