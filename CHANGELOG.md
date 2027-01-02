# Changelog

## 3.5.0 (2027-01-02)

### Added
- **Live Preview (zero-flicker auto-compile)**: Minimalist `Live` toggle pill beside `Compile` with persisted `livePreview` (default on) and configurable `liveDelayMs` (`0.8s` / `1.2s` / `2.0s` in `···` menu).
- **Fast single-pass live compile** (`fast: true` on `ls_compile` / `latex_compile`): Skips `bibtex`/`biber` and extra passes during live typing, while manual `Compile` (`Ctrl/Cmd+Shift+S`) and `.bib` edits always run a full multi-pass build.
- **Zero-flicker double-buffered PDF updates**: Parses the new PDF before mutating DOM, reuses existing page cards, renders pages into offscreen canvases, swaps canvas frames atomically, and updates selectable text layers cleanly with pixel-stable scroll preservation.
- **Syntax-aware pause & trailing coalescing**: Waits quietly when inline linter reports unclosed braces/math/environments (`Waiting (syntax)`), preserves the previous valid PDF without auto-opening Diagnostics during live builds, and queues edits or manual full builds seamlessly while compiling.
- **`Releases & updates` menu item** in `···` opening the GitHub Releases page on user click via `app.openLink` (zero background network requests) plus Updating docs in `README.md`.

## 3.4.0 (2026-12-25)

### Added
- Bundled `skills/latex-studio/SKILL.md` so Antigravity discovers dedicated LaTeX studio workflows alongside MCP tools.
- Modularized server core into `lib/core.mjs` with symlink-safe `safeFilePath`, file-path-aware `resolvePaperTarget`, project-wide custom macro extraction, BibTeX/Biber diagnostic parsing, and safe `cleanAuxFiles`.
- Recent folders switcher (last 6 existing folders) and persisted UI preferences (`wordWrap`, `mathPreviewEnabled`, `paperDim`, `splitRatio`, `enginePref`, `autoCompileOnSave`) stored atomically in `PLUGIN_DATA/state.json`.
- Manual TeX engine override (`Auto` / `pdflatex` / `xelatex` / `lualatex`), auto-compile on save toggle, **Clean auxiliary files**, and **Run ChkTeX lint** menu actions.
- Autocomplete for `\input{}` / `\include{}` / `\subfile{}` / `\bibliography{}` project files, `\nameref{}`, and custom project macros.
- Automated `node:test` suite (`npm test`) covering Marketplace compliance, unit tests, isolated zero-`node_modules` stdio MCP integration, and real `pdflatex` + SyncTeX E2E.

### Fixed
- Fixed `listProjectFiles` previously hiding user files starting with `example_`.
- Fixed `lib/synctex.mjs` merging content boxes per file instead of per line, preserving hbox fallbacks.
- Fixed compile concurrency with per-project `compileLocks` and actionable missing-engine errors.
- Fixed `switchFile` so it aborts switching when saving unsaved edits fails.
- Fixed `menuRefresh` using `window.confirm()` (replaced with safe two-click confirmation for sandboxed iframes).
- Fixed `applyZoomRelayout` skipping zoom label updates when toggling between `Fit` and `100%`.
- Fixed `renderPdfEmpty` leaking `IntersectionObserver` subscriptions on detached DOM nodes.
- Expanded `latex_lint.js` math/verbatim environments, BibTeX quote handling, and `latex_lang.js` `\[...\]` / `\(...\)` + comment handling.
- Memoized local macro extraction in `math_preview.js`, ignored `%` comments, and supported multi-line inline math.
- Added full keyboard resizing on the split divider, `aria-hidden` / `aria-label` / `aria-expanded` accessibility attributes, `color-scheme`, `overscroll-behavior: contain`, `prefers-reduced-motion`, and narrow-viewport topbar polish.

## 3.3.0 (2026-12-25)

### Added
- Pre-bundled zero-dependency `dist/server.mjs` and `dist/app.html` (CodeMirror 6, `pdf.js` in-thread worker, KaTeX with base64 `.woff2` fonts).
- Minimalist split-pane workspace with collapsible `Files` / `Outline` drawer and responsive floating PDF dock.
- Inline LaTeX autocomplete, real-time syntax linter, offline KaTeX formula preview, and bidirectional SyncTeX.
- Cross-platform native folder picker (Windows Explorer, macOS Finder, Linux `zenity`/`kdialog`).
- Plain-text README header optimized for Antigravity Plugin Overview rendering.
