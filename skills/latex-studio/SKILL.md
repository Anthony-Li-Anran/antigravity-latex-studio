---
name: latex-studio
description: >-
  Open, edit, compile, preview, and diagnose local LaTeX papers in Antigravity
  using the LaTeX Studio MCP App side pane (CodeMirror 6, vector PDF.js preview,
  bidirectional SyncTeX, offline KaTeX formula preview, and multi-pass TeX builds).
  Use when the user asks to open a .tex paper, compile LaTeX to PDF, fix LaTeX
  errors or warnings, or verify their local TeX/Biber/SyncTeX toolchain.
---

# LaTeX Studio

Interactive LaTeX compilation and live preview studio for Antigravity, powered by
the **`latex-studio_latex-studio`** MCP server.

## Core Tools

| Tool | Purpose | Key Arguments |
| --- | --- | --- |
| `open_latex_studio` | Open or refresh the side-pane editor & vector PDF preview | `paperDir` (folder or `.tex` file path), `activeFile` (optional relative path) |
| `latex_compile` | Run smart multi-pass TeX (`pdflatex` / `xelatex` / `lualatex` + `biber` / `bibtex` + SyncTeX) and return structured diagnostics | `paperDir`, `mainFile`, `engine` (`auto` \| `pdflatex` \| `xelatex` \| `lualatex`), `runChktex` (bool) |
| `latex_doctor` | Inspect local TeX toolchain binaries and plugin data directory | *(none)* |

Internal `ls_*` tools are app-only and called directly by the side-pane UI.

## Standard Workflows

1. **Open a paper**: Call `open_latex_studio` with the user's paper folder (or a `.tex` file path inside it — the parent directory is resolved automatically).
2. **Edit & compile**: Edit `.tex`/`.bib`/`.sty` files normally on disk, then call `latex_compile`. The open side pane auto-polls file and PDF timestamps and refreshes live.
3. **Fix compilation issues**: Read the structured `diagnostics` array (severity, `file`, `line`, `message`, `detail` — includes LaTeX, BibTeX, Biber, and optional ChkTeX output), patch the exact lines, and re-run `latex_compile` until `errorCount` is `0`.
4. **Missing TeX toolchain**: Call `latex_doctor` first. If `pdflatex`/`xelatex` are missing, tell the user to install TeX Live, MacTeX, MiKTeX, or TinyTeX (or set `LATEX_STUDIO_TEX_BIN`).

## Guardrails

- Prefer `latex_compile` over ad-hoc shell invocations so engine auto-detection (`% !TEX program`, `xeCJK`/`fontspec`, `luacode`), bibliography passes (`biber`/`bibtex`), compile locking, and SyncTeX stay consistent.
- Never delete `.tex`, `.bib`, `.sty`, `.cls`, `.pdf`, or `.synctex.gz` when cleaning build artifacts; the UI provides **Clean auxiliary files** for safe cleanup.
