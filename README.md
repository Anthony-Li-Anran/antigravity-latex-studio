# LaTeX Studio for Antigravity

LaTeX compilation and live preview studio for **Google Antigravity** (Windows, macOS, and Linux).

`v3.5.0` · [MIT License](./LICENSE) · `Node.js >= 20` · `Zero-Dependency MCP App` · [Awesome Antigravity Plugins](https://github.com/biTQ-m/awesome-antigravity-plugins)

## Features

- **Minimalist Split-Pane Workspace**: Single 44px breadcrumb header (`project / file`), collapsible tabbed `Files` / `Outline` drawer, full-bleed paper stage with a responsive floating capsule dock (page jump, zoom, Fit toggle, dark paper eye-care mode), keyboard-resizable split divider, and persisted UI preferences.
- **Live Preview (Zero-Flicker Auto-Compile)**: Toggle `Live` right beside `Compile` for automatic single-pass TeX builds (`0.8s` / `1.2s` / `2.0s` delay in `···`), syntax-aware pause when braces/math/environments are still unclosed, coalesced trailing queue, silent failure handling (keeps previous valid PDF without popping logs), and double-buffered offscreen canvas + text-layer swaps with zero white flash and locked scroll position. Manual `Compile` (`Ctrl/Cmd+Shift+S`) or `.bib` edits always run a full multi-pass build with bibliography.
- **CodeMirror 6 Editor**: Clean `.tex` / `.bib` syntax highlighting (including `$...$`, `$$...$$`, `\[...\]`, and `\(...\)`), bracket matching, search & `:line` jump, line commenting, word wrap toggle, and diagnostic line highlights.
- **Inline Autocomplete**:
  - Type `\` for 120+ academic LaTeX commands plus your project's own custom macros (`\newcommand`, `\renewcommand`, `\DeclareMathOperator`).
  - Type `\begin{` for common environments with automatic closing `\end{...}`.
  - Type `\cite{` / `\ref{` / `\eqref{` / `\nameref{` to complete real BibTeX keys and `\label`s indexed across your project (refreshed immediately on save).
  - Type `\input{` / `\include{` / `\subfile{` / `\bibliography{` to complete project `.tex` and `.bib` files.
- **Real-Time Syntax & Bug Linting**: Live squiggly underlines for unclosed/mismatched `{}`, `[]`, `()` (interval-safe in math mode including `cases` and matrices), `\begin`/`\end` pairing, unclosed `$`/`$$`/`\[`/`\(`, `\left`/`\right` balance, duplicate `\label`, and undefined `\ref`/`\cite`.
- **Offline KaTeX Formula Preview**: Place your cursor inside any inline or display math expression (`$...$`, `$$...$$`, `\[...\]`, `\(...\)`, `equation`, `align`, `gather`, etc.) for a crisp floating rendered preview. Automatically merges document and project-wide macros from `main.tex` and `.sty` files. Toggle anytime via `···` → `Formula preview`.
- **Offline Vector `pdf.js` Preview**: Chunked base64 PDF streaming (zero temp `.jpg` files in your paper directory), HiDPI rendering, selectable text layer, scroll preservation across recompiles, and previous-PDF retention when a build fails.
- **Bidirectional SyncTeX**:
  - **Forward** (source → PDF): `Ctrl/Cmd + Click`, `Ctrl/Cmd + J`, or click `Sync`.
  - **Reverse** (PDF → source): `Ctrl/Cmd + Click` or double-click any PDF page to jump back to the exact `.tex` file and line.
- **PDF & Source Quote / Comment to Chat**: Select text inside the PDF (or editor) to attach a labeled quote pill into Antigravity's composer or send a review comment straight into the conversation, with SyncTeX line attribution.
- **Recent Folders & Native OS Folder Picker**: Quickly reopen your last 6 paper folders or browse via your real system dialog:
  - **Windows**: Native Explorer dialog (Python Tk `askdirectory` with HiDPI awareness, WPF `OpenFileDialog` fallback).
  - **macOS**: Native Finder dialog (`osascript`).
  - **Linux**: Native `zenity` / `kdialog` dialog (Python Tk fallback).
- **Smart Multi-Pass TeX Engine**: Auto-discovers **TeX Live / MacTeX / MiKTeX / TinyTeX** (and `LATEX_STUDIO_TEX_BIN` override). Supports `% !TEX root`, `subfiles`, `% !TEX program`, manual engine override (`Auto` / `pdflatex` / `xelatex` / `lualatex`), auto-compile on save, automatic `biber` (`.bcf`) or `bibtex`, BibTeX/Biber diagnostic parsing, compile locking, early stop on Pass 1 fatal error, safe **Clean auxiliary files**, and optional **ChkTeX** lint.
- **Bundled Agent Skill**: Ships with `skills/latex-studio/SKILL.md` so Antigravity knows when and how to open, compile, and diagnose your paper automatically.
- **Live Sync with Agent Edits**: Lightweight mtime polling automatically refreshes the editor and PDF whenever Antigravity edits or compiles your paper.

## Requirements

- **Google Antigravity** (Desktop App supporting MCP App side-pane plugins)
- **Node.js `>= 20`** on `PATH`
- **Local TeX distribution** (any one):
  - **macOS**: MacTeX / TeX Live (`/Library/TeX/texbin`) or TinyTeX
  - **Windows**: MiKTeX or TeX Live (plus Python 3 with `tkinter` recommended for the native Explorer folder dialog)
  - **Linux**: TeX Live (`zenity` or `kdialog` recommended for the native folder dialog)

## Installation (Zero `npm install` Required)

Both `dist/server.mjs` and `dist/app.html` are pre-bundled in the repository and GitHub release source archives, so installation works **out of the box with zero `npm install`**.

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

### Option 3: Release Source Archive

Download the `v3.5.0` Source code `.zip` or `.tar.gz` from [GitHub Releases](https://github.com/Anthony-Li-Anran/antigravity-latex-studio/releases), extract it, and place the folder at `~/.gemini/config/plugins/latex-studio`.

Then restart/refresh Antigravity and open **LaTeX Studio** from the side pane **`+`** menu, or ask: *"Open LaTeX Studio for my current paper"*.

## Updating

Because LaTeX Studio makes **zero background network requests**, updates are always user-initiated (you can open the Releases page anytime from `···` → `Releases & updates`):

- **Git clone (macOS / Linux):** `git -C ~/.gemini/config/plugins/latex-studio pull`
- **Git clone (Windows PowerShell):** `git -C "$env:USERPROFILE\.gemini\config\plugins\latex-studio" pull`
- **Antigravity CLI:** `agy plugin install https://github.com/Anthony-Li-Anran/antigravity-latex-studio`
- **Community Marketplace:** Click **Update** in the sidebar.

Then refresh/reopen the **LaTeX Studio** pane (or restart Antigravity) to load the latest bundle.

## Security & Privacy

- **100% Local**: Runs entirely on your machine against your local TeX distribution. No external network requests, no cloud uploads, and zero telemetry.
- **Strict Sandbox CSP**: The MCP App UI bundles CodeMirror 6, `pdf.js`, and KaTeX (with inline base64 `.woff2` fonts) into a single self-contained HTML document that runs under `default-src 'none'`.
- **Path Confinement**: All file reads, writes, and cleanup operations enforce both lexical and realpath symlink confinement inside the opened paper directory.
- **Safe Cleanup**: **Clean auxiliary files** removes only standard TeX build artifacts (`.aux`, `.log`, `.out`, `.bbl`, `.bcf`, etc.) and never touches `.tex`, `.bib`, `.sty`, `.cls`, `.pdf`, or `.synctex.gz`.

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

- `open_latex_studio` — Open or refresh the side-pane workspace for a paper directory (or `.tex` file path).
- `latex_compile` — Compile a LaTeX document via smart multi-pass TeX with optional `engine` override and `runChktex`.
- `latex_doctor` — Inspect local TeX toolchain availability across platforms.
- Internal app-only tools (`ls_get_state`, `ls_save_file`, `ls_create_file`, `ls_compile`, `ls_get_pdf_chunk`, `ls_synctex_forward`, `ls_synctex_reverse`, `ls_poll_status`, `ls_pick_folder`, `ls_save_prefs`, `ls_clean_aux`).

## Development Build & Tests

If you modify source files under `src/`, `lib/`, or `server.mjs`:

```bash
npm install
npm run build
npm test
```

## License

MIT

---

## 简体中文快速上手

1. **零依赖开箱即用**：仓库与 Release 源码包已预打包 `dist/server.mjs` 与 `dist/app.html`，**无需执行 `npm install`**。
2. **环境要求**：Node.js `>= 20` + 本机 TeX 发行版（Windows MiKTeX/TeX Live、macOS MacTeX/TinyTeX、Linux TeX Live）。
3. **一键安装**：
   - CLI：`agy plugin install https://github.com/Anthony-Li-Anran/antigravity-latex-studio`
   - 或直接克隆到 `~/.gemini/config/plugins/latex-studio`，重启/刷新 Antigravity 后在右侧 **`+`** 菜单打开 **`LaTeX Studio`**。
4. **核心功能**：面向 Antigravity 的 LaTeX 编译预览平台——极简双栏界面、**Live Preview 即时无闪烁预览**（快慢双轨编译、可调延迟、语法未闭合静默等待、双缓冲原地重绘）、内置 Agent Skill、输入 `\` 智能补全（含项目自定义宏）、`\begin{` 环境自动闭合、`\cite{`/`\ref{`/`\input{` 联想真实文献、标签与文件、实时语法检查、离线 KaTeX 公式悬浮预览（支持跨文件宏）、矢量 PDF 预览与暗色护眼、双向 SyncTeX、PDF 划词 Quote/Comment 直发对话、最近文件夹、引擎切换、安全清理辅助文件、Windows/macOS/Linux 原生文件夹选择弹窗。
5. **一键更新**（零后台联网）：Git 安装执行 `git -C ~/.gemini/config/plugins/latex-studio pull`（Windows PowerShell：`git -C "$env:USERPROFILE\.gemini\config\plugins\latex-studio" pull`），或在 `···` → `Releases & updates` 查看新版本。
