<div align="center">
  <img src="./assets/logo.svg" width="96" height="96" alt="LaTeX Studio Logo" />
  <h1>LaTeX Studio for Antigravity</h1>
  <p>
    LaTeX compilation and live preview studio for <strong>Google Antigravity</strong> (Windows, macOS, and Linux).
  </p>
  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg" alt="Node.js >= 20" />
    <img src="https://img.shields.io/badge/MCP--App-Zero--Dependency%20Bundle-1967D2.svg" alt="Zero-Dependency Bundle" />
  </p>
</div>

## Features

- **Minimalist Split-Pane Workspace**: Single 44px breadcrumb header (`project / file`), collapsible tabbed `Files` / `Outline` drawer, full-bleed paper stage with a responsive bottom floating capsule dock (page jump, zoom, Fit toggle, dark paper eye-care mode), and zero sub-bars cluttering the canvas.
- **CodeMirror 6 Editor**: Clean `.tex` / `.bib` syntax highlighting, bracket matching, search & `:line` jump, line commenting, word wrap toggle, and diagnostic line highlights.
- **Inline Autocomplete**:
  - Type `\` for 120+ academic LaTeX commands (sections, operators, Greek letters, arrows, booktabs, formatting) with cursor-placed snippets.
  - Type `\begin{` for common environments with automatic closing `\end{...}`.
  - Type `\cite{` / `\ref{` / `\eqref{` to complete real BibTeX keys and `\label`s indexed across your project.
- **Real-Time Syntax & Bug Linting**: Live squiggly underlines for unclosed/mismatched `{}`, `[]`, `()` (interval-safe in math mode), `\begin`/`\end` pairing, unclosed `$`/`$$`/`\[`/`\(`, `\left`/`\right` balance, duplicate `\label`, and undefined `\ref`/`\cite`.
- **Offline KaTeX Formula Preview**: Place your cursor inside any inline or display math expression (`$...$`, `$$...$$`, `\[...\]`, `equation`, `align`, `gather`, etc.) for a crisp floating rendered preview. Extracts document `\newcommand` / `\DeclareMathOperator` macros automatically. Toggle anytime via `···` → `Formula preview`.
- **Offline Vector `pdf.js` Preview**: Chunked base64 PDF streaming (zero temp `.jpg` files in your paper directory), HiDPI rendering, selectable text layer, scroll preservation across recompiles, and previous-PDF retention when a build fails.
- **Bidirectional SyncTeX**:
  - **Forward** (source → PDF): `Ctrl/Cmd + Click`, `Ctrl/Cmd + J`, or click `Sync`.
  - **Reverse** (PDF → source): `Ctrl/Cmd + Click` or double-click any PDF page to jump back to the exact `.tex` file and line.
- **PDF & Source Quote / Comment to Chat**: Select text inside the PDF (or editor) to attach a labeled quote pill into Antigravity's composer or send a review comment straight into the conversation, with SyncTeX line attribution.
- **Native OS Folder Picker**: Opens your real system folder dialog via `Browse...` on every OS:
  - **Windows**: Native Windows 11 Explorer dialog (Python Tk `askdirectory` with HiDPI awareness, WPF `OpenFileDialog` fallback).
  - **macOS**: Native Finder dialog (`osascript`).
  - **Linux**: Native `zenity` / `kdialog` dialog (Python Tk fallback).
- **Smart Multi-Pass TeX Engine**: Auto-discovers **TeX Live / MacTeX / MiKTeX / TinyTeX** (and `LATEX_STUDIO_TEX_BIN` override). Supports `% !TEX root`, `subfiles`, `% !TEX program`, automatic `xelatex` / `lualatex` / `pdflatex` switching, automatic `biber` (`.bcf`) or `bibtex`, early stop on Pass 1 fatal error, and optional `chktex`.
- **Live Sync with Agent Edits**: Lightweight mtime polling automatically refreshes the editor and PDF whenever Antigravity edits or compiles your paper.

## Requirements

- **Google Antigravity** (Desktop App supporting MCP App side-pane plugins)
- **Node.js `>= 20`** on `PATH`
- **Local TeX distribution** (any one):
  - **macOS**: MacTeX / TeX Live (`/Library/TeX/texbin`) or TinyTeX
  - **Windows**: MiKTeX or TeX Live (plus Python 3 with `tkinter` recommended for the native Win11 folder dialog)
  - **Linux**: TeX Live (`zenity` or `kdialog` recommended for the native folder dialog)

## Installation (Zero `npm install` Required)

Both `dist/server.mjs` and `dist/app.html` are pre-bundled in the repository and release archive, so installation works **out of the box with zero `npm install`**.

### Option 1: Antigravity CLI

```bash
agy plugin install https://github.com/Anthony-Li-Anran/antigravity-latex-studio
```

### Option 2: Git Clone

**macOS / Linux:**

```bash
git clone https://github.com/Anthony-Li-Anran/antigravity-latex-studio.git ~/.gemini/config/plugins/latex-studio
```

**Windows (PowerShell):**

```powershell
git clone https://github.com/Anthony-Li-Anran/antigravity-latex-studio.git "$env:USERPROFILE\.gemini\config\plugins\latex-studio"
```

### Option 3: Release Archive

Download `latex-studio-v3.3.0.zip` from [GitHub Releases](https://github.com/Anthony-Li-Anran/antigravity-latex-studio/releases) and extract the `latex-studio` folder into `~/.gemini/config/plugins/`.

Then restart/refresh Antigravity and open **LaTeX Studio** from the side pane **`+`** menu, or ask: *"Open LaTeX Studio for my current paper"*.

## Keyboard Shortcuts

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| Save | `Ctrl+S` | `⌘S` |
| Save & Compile | `Ctrl+Shift+S` | `⇧⌘S` |
| Forward SyncTeX (`.tex` → PDF) | `Ctrl+J` or `Ctrl+Click` | `⌘J` or `⌘Click` |
| Reverse SyncTeX (PDF → `.tex`) | `Ctrl+Click` or double-click | `⌘Click` or double-click |
| Find / Go to line | `Ctrl+F` / `Ctrl+G` | `⌘F` / `⌘G` |
| Toggle `%` comment | `Ctrl+/` | `⌘/` |
| Toggle Files & Outline drawer | `Ctrl+B` | `⌘B` |
| Toggle Diagnostics sheet | `Ctrl+Shift+J` | `⇧⌘J` |
| Toggle Word Wrap | `Alt+Z` | `⌥Z` |

## MCP Tools

- `open_latex_studio` — Open or refresh the side-pane workspace for a paper directory.
- `latex_compile` — Compile a LaTeX document via smart multi-pass TeX with SyncTeX and return structured diagnostics.
- `latex_doctor` — Inspect local TeX toolchain availability across platforms.
- Internal app-only tools (`ls_get_state`, `ls_save_file`, `ls_create_file`, `ls_compile`, `ls_get_pdf_chunk`, `ls_synctex_forward`, `ls_synctex_reverse`, `ls_poll_status`, `ls_pick_folder`).

## Development Build

If you modify source files under `src/` or `server.mjs`:

```bash
npm install
npm run build
```

This rebuilds both `dist/server.mjs` and `dist/app.html`.

## License

MIT

---

## 简体中文快速上手

1. **零依赖开箱即用**：仓库与 Release 压缩包已预打包 `dist/server.mjs` 与 `dist/app.html`，**无需执行 `npm install`**。
2. **环境要求**：Node.js `>= 20` + 本机 TeX 发行版（Windows MiKTeX/TeX Live、macOS MacTeX/TinyTeX、Linux TeX Live）。
3. **一键安装**：
   - CLI：`agy plugin install https://github.com/Anthony-Li-Anran/antigravity-latex-studio`
   - 或直接克隆到 `~/.gemini/config/plugins/latex-studio`，重启/刷新 Antigravity 后在右侧 **`+`** 菜单打开 **`LaTeX Studio`**。
4. **核心功能**：面向 Antigravity 的 LaTeX 编译预览平台——极简双栏界面、输入 `\` 智能补全、`\begin{` 环境自动闭合、`\cite{`/`\ref{` 联想真实文献与标签、实时语法检查、离线 KaTeX 公式悬浮预览、矢量 PDF 预览与暗色护眼、双向 SyncTeX、PDF 划词 Quote/Comment 直发对话、Windows/macOS/Linux 原生文件夹选择弹窗。
