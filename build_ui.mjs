import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(__dirname, "dist");
fs.mkdirSync(outDir, { recursive: true });

// 1. Bundle zero-dependency MCP Server -> dist/server.mjs
await esbuild.build({
  entryPoints: [path.join(__dirname, "server.mjs")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  minify: true,
  outfile: path.join(outDir, "server.mjs"),
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: "info",
});
const serverSize = fs.statSync(path.join(outDir, "server.mjs")).size;
console.log(`Built dist/server.mjs (${serverSize} bytes)`);

// 2. Bundle single-file MCP App UI -> dist/app.html
const built = await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "app.js")],
  bundle: true,
  format: "esm",
  minify: true,
  write: false,
  target: "es2022",
  logLevel: "info",
});

const jsCode = built.outputFiles[0].text;
const cssCode = fs.readFileSync(path.join(__dirname, "src", "styles.css"), "utf-8");

// Inline KaTeX CSS with base64 .woff2 fonts only (keeps CSP strict default-src 'none' & compact bundle)
function loadKatexCssInlined() {
  const katexDir = path.join(__dirname, "node_modules", "katex", "dist");
  const rawCss = fs.readFileSync(path.join(katexDir, "katex.min.css"), "utf-8");
  return rawCss.replace(/@font-face\{[^}]*\}/g, (block) => {
    const woff2M = block.match(/url\((fonts\/[^)]+\.woff2)\)\s*format\("woff2"\)/);
    if (!woff2M) return "";
    const fontPath = path.join(katexDir, woff2M[1]);
    if (!fs.existsSync(fontPath)) return "";
    const b64 = fs.readFileSync(fontPath).toString("base64");
    return block.replace(/src:[^;}]+/, `src:url(data:font/woff2;base64,${b64}) format("woff2")`);
  });
}

const katexCss = loadKatexCssInlined();

const html = `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>LaTeX Studio</title>
<style>
${katexCss}
${cssCode}
</style>
</head>
<body>
<div class="studio-root">
  <!-- Single calm 44px header -->
  <header class="topbar">
    <div class="top-left">
      <button id="btnSidebar" class="icon-btn" title="Files &amp; Outline (Ctrl+B)" aria-label="Toggle sidebar">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2.5"></rect>
          <line x1="9" y1="4" x2="9" y2="20"></line>
        </svg>
      </button>

      <nav class="breadcrumb" aria-label="Project and file">
        <div class="crumb-wrap">
          <button id="btnProject" class="crumb-btn crumb-project" title="Switch paper directory" aria-haspopup="true" aria-expanded="false">
            <span id="projectName" class="crumb-label">LaTeX Studio</span>
          </button>
          <div id="projectPopover" class="popover project-popover">
            <div class="popover-label">Paper folder</div>
            <div class="popover-row">
              <input id="dirInput" class="clean-input" aria-label="Paper folder path" autocomplete="off" placeholder="Path to LaTeX folder…" spellcheck="false" />
              <button id="btnBrowseDir" class="btn-secondary" title="Browse local folder">Browse…</button>
              <button id="btnLoadDir" class="btn-secondary">Open</button>
            </div>
            <div id="recentDirsWrap" class="recent-dirs-wrap" style="display:none;">
              <div class="popover-label">Recent folders</div>
              <div id="recentDirsList" class="recent-dirs-list"></div>
            </div>
            <div class="popover-meta">
              <span id="popoverMainInfo">Main: main.tex</span>
              <span id="popoverFileCount">0 files</span>
            </div>
          </div>
        </div>

        <span class="crumb-sep" aria-hidden="true">/</span>

        <div class="crumb-wrap">
          <button id="btnFileSwitch" class="crumb-btn crumb-file" title="Switch file" aria-haspopup="true" aria-expanded="false">
            <span id="activeFileName" class="crumb-label">main.tex</span>
            <span id="dirtyDot" class="dirty-dot" title="Unsaved changes"></span>
            <svg class="crumb-chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          <div id="filePopover" class="popover file-popover">
            <div id="quickFileList" class="quick-file-list"></div>
            <div class="quick-new-file">
              <input id="quickNewFileInput" class="clean-input" aria-label="Create new file" autocomplete="off" placeholder="+ New file (e.g. sections/intro.tex)…" spellcheck="false" />
            </div>
          </div>
        </div>
      </nav>
    </div>

    <div class="top-right">
      <button id="statusBadge" class="status-pill status-idle" title="Toggle Problems &amp; Build Log (Ctrl+Shift+J)">
        <span class="status-dot" aria-hidden="true"></span>
        <span id="statusText">Loading…</span>
      </button>

      <div class="pane-toggles">
        <button id="btnToggleCode" class="icon-btn is-active" title="Show/hide Code pane" aria-label="Toggle Code pane">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="8 7 3 12 8 17"></polyline>
            <polyline points="16 7 21 12 16 17"></polyline>
            <line x1="14" y1="4" x2="10" y2="20"></line>
          </svg>
        </button>
        <button id="btnTogglePdf" class="icon-btn is-active" title="Show/hide PDF preview" aria-label="Toggle PDF pane">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
        </button>
      </div>

      <div class="more-wrap">
        <button id="btnMore" class="icon-btn" title="More actions" aria-label="More actions" aria-haspopup="true" aria-expanded="false">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="5" cy="12" r="1.5"></circle>
            <circle cx="12" cy="12" r="1.5"></circle>
            <circle cx="19" cy="12" r="1.5"></circle>
          </svg>
        </button>
        <div id="morePopover" class="popover more-popover" role="menu">
          <button id="menuSave" class="menu-item" role="menuitem"><span>Save</span><kbd>Ctrl+S</kbd></button>
          <button id="menuFind" class="menu-item" role="menuitem"><span>Find in file</span><kbd>Ctrl+F</kbd></button>
          <button id="menuGoto" class="menu-item" role="menuitem"><span>Go to line</span><kbd>Ctrl+G</kbd></button>
          <button id="menuSync" class="menu-item" role="menuitem"><span>Sync to PDF</span><kbd>Ctrl+J</kbd></button>
          <div class="menu-sep"></div>
          <button id="menuEngine" class="menu-item" role="menuitem"><span>Engine</span><span id="menuEngineState" class="menu-state">Auto</span></button>
          <button id="menuLivePreview" class="menu-item" role="menuitem"><span>Live preview</span><span id="menuLivePreviewState" class="menu-state">On</span></button>
          <button id="menuLiveDelay" class="menu-item" role="menuitem"><span>Live delay</span><span id="menuLiveDelayState" class="menu-state">1.2s</span></button>
          <button id="menuWrap" class="menu-item" role="menuitem"><span>Word wrap</span><span id="menuWrapState" class="menu-state">On</span></button>
          <button id="menuMathPreview" class="menu-item" role="menuitem"><span>Formula preview</span><span id="menuMathPreviewState" class="menu-state">On</span></button>
          <div class="menu-sep"></div>
          <button id="menuChktex" class="menu-item" role="menuitem"><span>Run ChkTeX lint</span></button>
          <button id="menuCleanAux" class="menu-item" role="menuitem"><span>Clean auxiliary files</span></button>
          <button id="menuRefresh" class="menu-item" role="menuitem"><span>Reload from disk</span></button>
          <button id="menuLogs" class="menu-item" role="menuitem"><span>Build diagnostics</span><kbd>Ctrl+Shift+J</kbd></button>
          <div class="menu-sep"></div>
          <button id="menuReleases" class="menu-item" role="menuitem"><span>Releases &amp; updates</span><span class="menu-state">v3.5.0</span></button>
        </div>
      </div>

      <button id="btnLiveToggle" class="live-pill is-active" type="button" title="Toggle Live Preview (auto-compile after typing)" aria-pressed="true">
        <span class="live-dot" aria-hidden="true"></span>
        <span class="live-label">Live</span>
      </button>

      <button id="btnCompile" class="btn-primary" title="Save &amp; Compile PDF (Ctrl+Shift+S)">
        <span class="spinner" aria-hidden="true"></span>
        <span id="compileLabel">Compile</span>
      </button>
    </div>
  </header>

  <!-- Body: Collapsible Tabbed Drawer + Full-Bleed Split Canvas -->
  <div class="main-body">
    <aside id="sidebar" class="sidebar collapsed" aria-label="Project navigation">
      <div class="sidebar-tabs" role="tablist">
        <button id="tabSideFiles" class="sidebar-tab active" role="tab" aria-selected="true">Files</button>
        <button id="tabSideOutline" class="sidebar-tab" role="tab" aria-selected="false">Outline</button>
        <button id="btnNewFile" class="icon-btn sidebar-add" title="New file" aria-label="New file">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
        </button>
      </div>
      <div id="newFileBox" class="new-file-box">
        <input id="newFileInput" class="clean-input" aria-label="New file path" autocomplete="off" placeholder="sections/intro.tex (Enter)…" spellcheck="false" />
      </div>
      <div id="sideFilesPanel" class="sidebar-list">
        <div id="fileList" class="sidebar-items"></div>
      </div>
      <div id="sideOutlinePanel" class="sidebar-list" style="display:none;">
        <div id="outlineList" class="sidebar-items"></div>
      </div>
    </aside>

    <div class="workspace-col">
      <div id="workspace" class="workspace">
        <!-- Left Pane: Editorial CodeMirror 6 Canvas (no sub-bar, no bordered footer) -->
        <section id="sourcePane" class="source-pane">
          <div class="editor-float-actions">
            <button id="btnSyncPdf" class="float-chip" title="Forward SyncTeX to PDF (Ctrl+J or Ctrl+Click)">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 3 21 3 21 9"></polyline>
                <line x1="10" y1="14" x2="21" y2="3"></line>
                <path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"></path>
              </svg>
              <span>Sync</span>
            </button>
            <button id="btnAttachCtx" class="float-chip attach-btn" title="Attach selected lines to next chat message">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
              </svg>
              <span id="attachLabel">Attach</span>
            </button>
            <button id="btnFind" class="float-icon-btn" title="Find in file (Ctrl+F)" aria-label="Find">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="11" cy="11" r="7"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
            </button>
          </div>

          <!-- Floating Find / Go-to-line Overlay -->
          <div id="findBar" class="find-bar">
            <input id="searchInput" class="find-input" aria-label="Find text or go to line" autocomplete="off" placeholder="Find or :line…" spellcheck="false" />
            <span id="findCount" class="find-count"></span>
            <button id="btnFindPrev" class="icon-btn" style="height:22px;min-width:22px;" title="Previous (Shift+Enter)" aria-label="Previous match">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="18 15 12 9 6 15"></polyline>
              </svg>
            </button>
            <button id="btnFindNext" class="icon-btn" style="height:22px;min-width:22px;" title="Next (Enter)" aria-label="Next match">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <button id="btnFindClose" class="icon-btn" style="height:22px;min-width:22px;" title="Close (Esc)" aria-label="Close find bar">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>

          <div id="editorHost" class="editor-host"></div>

          <!-- Subtle floating corner readout (zero vertical bar overhead) -->
          <div class="editor-float-meta">
            <button id="cursorPos" class="ghost-meta-btn" title="Go to line (Ctrl+G)">Ln 1, Col 1</button>
            <span class="meta-sep">·</span>
            <span id="wordCount">0 words</span>
          </div>
        </section>

        <!-- Hairline draggable divider (double-click resets 50/50) -->
        <div id="splitDivider" class="split-divider" role="separator" aria-orientation="vertical" aria-label="Resize editor and PDF panes" tabindex="0" title="Drag to resize · Arrow keys adjust · Double-click to reset"></div>

        <!-- Right Pane: Full-Bleed Paper Stage -->
        <section id="pdfPane" class="pdf-pane">
          <div id="pdfPages" class="pdf-scroll"></div>

          <!-- Floating bottom frosted pill dock -->
          <div class="pdf-dock" role="toolbar" aria-label="PDF controls">
            <button id="btnPrevPage" class="dock-btn" title="Previous page" aria-label="Previous page">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6"></polyline>
              </svg>
            </button>
            <input id="pageJumpInput" class="dock-page-input" value="0" aria-label="Current page" autocomplete="off" inputmode="numeric" />
            <span id="pageTotal" class="dock-page-total">/ 0</span>
            <button id="btnNextPage" class="dock-btn" title="Next page" aria-label="Next page">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </button>

            <span class="dock-sep" aria-hidden="true"></span>

            <button id="btnZoomOut" class="dock-btn" title="Zoom out" aria-label="Zoom out">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <line x1="6" y1="12" x2="18" y2="12"></line>
              </svg>
            </button>
            <button id="btnZoomFit" class="dock-zoom-btn" title="Fit width" aria-label="Toggle fit width or 100%">
              <span id="zoomLabel">Fit</span>
            </button>
            <button id="btnZoomIn" class="dock-btn" title="Zoom in" aria-label="Zoom in">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <line x1="12" y1="6" x2="12" y2="18"></line>
                <line x1="6" y1="12" x2="18" y2="12"></line>
              </svg>
            </button>

            <span class="dock-sep" aria-hidden="true"></span>

            <button id="btnPaperDim" class="dock-btn" title="Dark paper eye-care mode" aria-label="Toggle dark paper">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
              </svg>
            </button>
          </div>
        </section>
      </div>

      <!-- Bottom Collapsible Diagnostics Sheet -->
      <section id="logDrawer" class="log-drawer">
        <div class="log-header">
          <div class="log-tabs">
            <button id="tabProblems" class="log-tab active" data-logtab="problems">
              Problems <span id="tabProblemsCount" class="log-count">0</span>
            </button>
            <button id="tabBuildLog" class="log-tab" data-logtab="log">Build Log</button>
          </div>
          <div class="log-actions">
            <button id="btnAskFix" class="ask-fix-btn" title="Send diagnostics to chat">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z"></path>
              </svg>
              <span>Ask AI to fix</span>
            </button>
            <button id="btnCopyLog" class="icon-btn" style="height:24px;min-width:24px;" title="Copy log" aria-label="Copy log">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2"></rect>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
              </svg>
            </button>
            <button id="btnCloseLogs" class="icon-btn" style="height:24px;min-width:24px;" title="Close diagnostics" aria-label="Close">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
        </div>
        <div class="log-body">
          <div id="logProblemsView"></div>
          <pre id="logTailView" class="log-tail" style="display:none;"></pre>
        </div>
      </section>
    </div>
  </div>
</div>

<!-- Floating PDF Selection Toolbar -->
<div id="pdfSelectionBar" class="pdf-sel-bar" role="toolbar" aria-label="PDF selection actions">
  <button id="btnPdfQuote" class="sel-action-btn" title="Quote selected text into chat">Quote</button>
  <button id="btnPdfComment" class="sel-action-btn primary" title="Comment and send to chat">Comment</button>
</div>

<!-- Inline Comment Composer Popover -->
<div id="pdfCommentPopover" class="popover pdf-comment-popover">
  <div id="pdfCommentMeta" class="pdf-comment-meta">Page 1</div>
  <textarea id="pdfCommentInput" class="pdf-comment-input" aria-label="Comment on selected passage" autocomplete="off" rows="3" placeholder="Ask AI to edit or explain this passage (Ctrl+Enter to send)…"></textarea>
  <div class="pdf-comment-actions">
    <button id="btnPdfCommentCancel" class="btn-secondary">Cancel</button>
    <button id="btnPdfCommentSend" class="btn-primary-sm">Send</button>
  </div>
</div>

<div id="toast" class="toast" role="status" aria-live="polite"></div>

<script type="module">
${jsCode}
</script>
</body>
</html>`;

fs.writeFileSync(path.join(outDir, "app.html"), html, "utf-8");
console.log(`Built dist/app.html (${html.length} bytes)`);
