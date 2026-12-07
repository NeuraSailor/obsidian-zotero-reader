# Reader engine (vendored build output)

This directory holds the prebuilt output of the Zotero Reader engine used by
this plugin. It is **not** hand-written code — do not edit files here.

## Provenance

- Source: https://github.com/duanxianpi/obsidian-zotero-reader
- Branch: `zotflow`
- Commit: `e6dfec2` (chore(repo): enforce LF line endings)
- Submodules pinned by that commit:
  - `epubjs/epub.js` @ `e68c8b9`
  - `pdfjs/pdf.js` (Zotero fork) @ `6cb4c47`
  - `structured-document-text` @ `9a33768`
- License: AGPL-3.0 (see `../../LICENSE` and `build/obsidian/reader.js.LICENSE.txt`)

## Rebuilding

```bash
git clone --recurse-submodules -b zotflow https://github.com/duanxianpi/obsidian-zotero-reader.git reader-engine
cd reader-engine
npm install
PDFJS_CONFIG=obsidian bash pdfjs/build      # builds pdf.js (generic/minified-legacy)
npx webpack --config webpack.obsidian.js --mode production
```

Notes:

- `webpack.obsidian.js` expects `document-worker.lock.json` one level above the
  engine repo (as in the ZotFlow repo); copy it from ZotFlow before building.
- The ZoteroLocalePlugin downloads `.ftl` files from raw.githubusercontent.com;
  if that host is unreachable, fetch them via the GitHub API and write
  `locales/.signature` with the commit hash from `.zotero-locale-commit`.
- Copy `build/obsidian/` over this directory afterwards. The plugin's esbuild
  step inlines every file except `document-worker/**` (reading-mode only,
  unused by this plugin).
