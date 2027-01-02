import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { EditorState, Compartment, StateEffect, StateField } from "@codemirror/state";
import {
  EditorView,
  Decoration,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting, bracketMatching } from "@codemirror/language";
import { SearchQuery, setSearchQuery, findNext, findPrevious, highlightSelectionMatches } from "@codemirror/search";
import * as pdfjsLib from "pdfjs-dist/build/pdf.min.mjs";
import * as pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.mjs";
import { latexLanguage, bibtexLanguage, latexHighlightStyle } from "./latex_lang.js";
import { createLatexCompletionExtension } from "./latex_complete.js";
import { createLatexLinterExtension } from "./latex_lint.js";
import { createMathPreviewExtension, toggleMathPreviewEffect } from "./math_preview.js";

// Run pdf.js worker in-thread so it works cleanly under strict MCP App CSP
globalThis.pdfjsWorker = pdfjsWorker;

const app = new App({ name: "LaTeX Studio", version: "3.5.0" }, {});
const IS_MAC = /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const ENGINE_ORDER = ["auto", "pdflatex", "xelatex", "lualatex"];
const ENGINE_LABELS = { auto: "Auto", pdflatex: "pdflatex", xelatex: "xelatex", lualatex: "lualatex" };
const LIVE_DELAY_OPTIONS = [800, 1200, 2000];

function joinDisplayPath(dir, rel) {
  if (!dir) return rel || "";
  const sep = dir.startsWith("/") ? "/" : "\\";
  const cleanDir = dir.replace(/[\\/]+$/, "");
  const cleanRel = String(rel || "").replace(/\//g, sep);
  return cleanRel ? `${cleanDir}${sep}${cleanRel}` : cleanDir;
}

function applyPlatformShortcuts() {
  if (!IS_MAC) return;
  const fmt = (s) =>
    s
      .replace(/Ctrl\+Shift\+/g, "⇧⌘")
      .replace(/Ctrl\+Alt\+/g, "⌥⌘")
      .replace(/Ctrl\+/g, "⌘")
      .replace(/Alt\+/g, "⌥")
      .replace(/Shift\+/g, "⇧")
      .replace(/Enter/g, "↵");
  document.querySelectorAll("kbd").forEach((el) => {
    el.textContent = fmt(el.textContent || "");
  });
  document.querySelectorAll("[title]").forEach((el) => {
    const t = el.getAttribute("title");
    if (t && /(Ctrl|Alt|Shift)\+|Enter/.test(t)) el.setAttribute("title", fmt(t));
  });
  document.querySelectorAll("[placeholder]").forEach((el) => {
    const p = el.getAttribute("placeholder");
    if (p && /(Ctrl|Alt|Shift)\+|Enter/.test(p)) el.setAttribute("placeholder", fmt(p));
  });
}

const MAX_RENDERED_PAGES = 10;
const POLL_INTERVAL_MS = 2500;

const state = {
  paperDir: "",
  projectName: "LaTeX Studio",
  dirExists: false,
  files: [],
  mainFile: "main.tex",
  activeFile: "",
  content: "",
  savedContent: "",
  outline: [],
  bibKeys: [],
  labels: [],
  macros: {},
  recentDirs: [],
  mathPreviewEnabled: true,
  enginePref: "auto",
  autoCompileOnSave: false,
  livePreview: true,
  liveDelayMs: 1200,
  liveLintErrorCount: 0,
  livePausedOnSyntax: false,
  pendingLiveCompile: false,
  pendingFullCompile: false,
  fileMtimeMs: 0,
  pdfExists: false,
  pdfMtimeMs: 0,
  pdfSizeBytes: 0,
  synctexExists: false,

  // PDF.js state
  pdfDoc: null,
  pdfRenderGen: 0,
  pageSlots: [],
  visiblePages: new Set(),
  renderedPagesOrder: [],
  pageCount: 0,
  currentPage: 1,
  zoomMode: "fit", // fit | manual
  manualScale: 1.0,
  currentScale: 1.0,
  paperDim: false,
  pageObserver: null,
  renderQueueRunning: false,

  // Layout & editor UI state
  showCode: true,
  showPdf: true,
  sidebarOpen: window.innerWidth >= 1040,
  sidebarTab: "files", // files | outline
  wordWrap: true,
  showLogs: false,
  logTab: "problems", // problems | log
  compiling: false,
  diagnostics: [],
  logTail: "",
  splitRatio: 0.48,
  activeLine: 1,
  activeCol: 1,
  findOpen: false,
  findQuery: "",
  findMatchesCount: 0,
  findCurrentIdx: 0,

  // PDF selection popover state
  pendingPdfSel: null, // { page, xPt, yPt, text, rect }

  // Safe two-click reload confirm (avoids blocked window.confirm in sandboxed iframe)
  reloadConfirmUntil: 0,

  // Host capabilities
  hostCaps: {
    message: false,
    updateModelContext: false,
    openLinks: false,
  },
};

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2300);
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isDirty() {
  return state.content !== state.savedContent;
}

function setStatus(text, kind = "idle") {
  const pill = $("statusBadge");
  const label = $("statusText");
  if (!pill || !label) return;
  label.textContent = text;
  pill.className = `status-pill status-${kind}`;
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/* ==================== CODEMIRROR 6 SETUP ==================== */

const langCompartment = new Compartment();
const wrapCompartment = new Compartment();

const setDiagnosticsEffect = StateEffect.define();
const setFlashLineEffect = StateEffect.define();

const diagLineField = StateField.define({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    for (const e of tr.effects) {
      if (e.is(setDiagnosticsEffect)) {
        const lineMap = new Map();
        for (const d of e.value || []) {
          if (!d.line || d.line < 1 || d.line > tr.state.doc.lines) continue;
          const prev = lineMap.get(d.line);
          if (prev !== "error") {
            lineMap.set(d.line, d.severity === "error" ? "error" : "warning");
          }
        }
        const sortedLines = Array.from(lineMap.keys()).sort((a, b) => a - b);
        const ranges = sortedLines.map((ln) => {
          const lineObj = tr.state.doc.line(ln);
          const cls = lineMap.get(ln) === "error" ? "cm-diag-err" : "cm-diag-warn";
          return Decoration.line({ class: cls }).range(lineObj.from);
        });
        return Decoration.set(ranges, true);
      }
    }
    return decos.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

const flashLineField = StateField.define({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    for (const e of tr.effects) {
      if (e.is(setFlashLineEffect)) {
        const ln = e.value;
        if (!ln || ln < 1 || ln > tr.state.doc.lines) return Decoration.none;
        const lineObj = tr.state.doc.line(ln);
        return Decoration.set([Decoration.line({ class: "cm-flash-line" }).range(lineObj.from)], true);
      }
    }
    return decos.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

let suppressDocChange = false;
let wordCountTimer = null;

function activeFileDiagnostics() {
  if (!state.activeFile) return [];
  const normActive = state.activeFile.replace(/\\/g, "/");
  const normMain = (state.mainFile || "main.tex").replace(/\\/g, "/");
  return state.diagnostics.filter((d) => {
    const df = (d.file || "").replace(/\\/g, "/");
    if (!df) return normActive === normMain;
    return df === normActive;
  });
}

function refreshEditorDiagnostics() {
  if (!editorView) return;
  editorView.dispatch({
    effects: setDiagnosticsEffect.of(activeFileDiagnostics()),
  });
}

function getLangExtension(filename) {
  if (filename && filename.toLowerCase().endsWith(".bib")) {
    return bibtexLanguage;
  }
  return latexLanguage;
}

const editorView = new EditorView({
  state: EditorState.create({
    doc: "",
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      history(),
      bracketMatching(),
      highlightSelectionMatches(),
      syntaxHighlighting(latexHighlightStyle),
      langCompartment.of(latexLanguage),
      wrapCompartment.of(EditorView.lineWrapping),
      diagLineField,
      flashLineField,
      createLatexCompletionExtension(() => ({
        activeFile: state.activeFile,
        bibKeys: state.bibKeys,
        labels: state.labels,
        files: state.files,
        macros: state.macros,
        docText: state.content,
      })),
      createLatexLinterExtension(
        () => ({
          activeFile: state.activeFile,
          bibKeys: state.bibKeys,
          labels: state.labels,
        }),
        (diags) => {
          const prevErr = state.liveLintErrorCount;
          state.liveLintErrorCount = (diags || []).filter((d) => d.severity === "error").length;
          if (prevErr > 0 && state.liveLintErrorCount === 0 && state.livePausedOnSyntax && state.livePreview) {
            state.livePausedOnSyntax = false;
            scheduleLiveCompile(450);
          }
        }
      ),
      createMathPreviewExtension(() => state.mathPreviewEnabled, () => state.macros),
      keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
      EditorView.domEventHandlers({
        mousedown(event, view) {
          if ((event.ctrlKey || event.metaKey) && event.button === 0) {
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos != null) {
              const ln = view.state.doc.lineAt(pos);
              const col = pos - ln.from + 1;
              setTimeout(() => runForwardSync(ln.number, col), 0);
            }
          }
          return false;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !suppressDocChange) {
          state.content = update.state.doc.toString();
          renderFilesAndTabs();
          scheduleWordCount();
          if (state.livePreview && state.paperDir && state.dirExists) {
            scheduleLiveCompile();
          }
          if (state.findOpen && state.findQuery && !state.findQuery.startsWith(":")) {
            updateFindStats();
          }
        }
        if (update.selectionSet || update.docChanged) {
          updateCursorMeta();
        }
      }),
    ],
  }),
  parent: $("editorHost"),
});

function setEditorDoc(text, filename) {
  const normalized = String(text ?? "").replace(/\r\n/g, "\n");
  suppressDocChange = true;
  editorView.dispatch({
    changes: { from: 0, to: editorView.state.doc.length, insert: normalized },
    selection: { anchor: 0 },
    effects: [
      langCompartment.reconfigure(getLangExtension(filename)),
      setDiagnosticsEffect.of(activeFileDiagnostics()),
      setFlashLineEffect.of(null),
    ],
  });
  suppressDocChange = false;
  state.content = normalized;
  state.savedContent = normalized;
  updateCursorMeta();
  updateWordCount();
}

function scheduleWordCount() {
  clearTimeout(wordCountTimer);
  wordCountTimer = setTimeout(updateWordCount, 220);
}

function updateWordCount() {
  const el = $("wordCount");
  if (!el) return;
  if (!state.activeFile || !state.activeFile.endsWith(".tex")) {
    const lineCount = editorView.state.doc.lines;
    el.textContent = `${lineCount} lines`;
    return;
  }
  const stripped = state.content
    .replace(/(^|[^\\])%.*/gm, "$1")
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, " ")
    .replace(/[{}[\]$_^~&]/g, " ");
  const words = stripped.trim() ? stripped.trim().split(/\s+/).length : 0;
  el.textContent = `~${words.toLocaleString()} words`;
}

function updateCursorMeta() {
  const sel = editorView.state.selection.main;
  const startLine = editorView.state.doc.lineAt(sel.from);
  const endLine = editorView.state.doc.lineAt(sel.to);
  const ln = startLine.number;
  const col = sel.from - startLine.from + 1;
  state.activeLine = ln;
  state.activeCol = col;
  updateActiveOutlineHighlight();

  if (!sel.empty) {
    const len = sel.to - sel.from;
    $("cursorPos").textContent = `Ln ${ln}, Col ${col} (${len} sel)`;
    $("attachLabel").textContent =
      endLine.number > ln ? `Attach L${ln}–${endLine.number}` : `Attach L${ln}`;
  } else {
    $("cursorPos").textContent = `Ln ${ln}, Col ${col}`;
    $("attachLabel").textContent = "Attach";
  }
}

let flashTimer = null;
function jumpToLine(lineNum, flash = false) {
  const totalLines = editorView.state.doc.lines;
  const clamped = Math.max(1, Math.min(totalLines, Number(lineNum) || 1));
  const lineObj = editorView.state.doc.line(clamped);
  editorView.dispatch({
    selection: { anchor: lineObj.from, head: lineObj.to },
    effects: [
      EditorView.scrollIntoView(lineObj.from, { y: "center" }),
      ...(flash ? [setFlashLineEffect.of(clamped)] : []),
    ],
  });
  editorView.focus();
  if (flash) {
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      editorView.dispatch({ effects: setFlashLineEffect.of(null) });
    }, 1450);
  }
}

function toggleLineComment() {
  const { doc, selection } = editorView.state;
  const startLine = doc.lineAt(selection.main.from);
  let endLineNum = doc.lineAt(selection.main.to).number;
  if (selection.main.to > selection.main.from && doc.lineAt(selection.main.to).from === selection.main.to) {
    endLineNum = Math.max(startLine.number, endLineNum - 1);
  }
  const lines = [];
  for (let i = startLine.number; i <= endLineNum; i++) {
    lines.push(doc.line(i));
  }
  const nonEmpty = lines.filter((l) => l.text.trim().length > 0);
  const allCommented = nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*%/.test(l.text));

  const changes = lines.map((l) => {
    if (allCommented) {
      const m = l.text.match(/^(\s*)%\s?/);
      return m ? { from: l.from, to: l.from + m[0].length, insert: m[1] } : { from: l.from, to: l.from, insert: "" };
    }
    return { from: l.from, to: l.from, insert: l.text.length ? "% " : "%" };
  });
  editorView.dispatch({ changes });
}

/* ==================== FIND BAR (CodeMirror SearchQuery) ==================== */

function updateFindStats() {
  const raw = $("searchInput").value;
  if (raw.startsWith(":")) {
    const target = Number(raw.slice(1).trim());
    $("findCount").textContent = Number.isFinite(target) && target > 0 ? `Go L${target}` : "Line #";
    return;
  }
  if (!raw) {
    $("findCount").textContent = "";
    editorView.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) });
    return;
  }
  const q = new SearchQuery({ search: raw, caseSensitive: false });
  editorView.dispatch({ effects: setSearchQuery.of(q) });

  const hay = state.content.toLowerCase();
  const needle = raw.toLowerCase();
  let count = 0;
  let idx = hay.indexOf(needle, 0);
  const curFrom = editorView.state.selection.main.from;
  let curRank = 0;
  while (idx >= 0 && count < 1000) {
    count++;
    if (idx <= curFrom) curRank = count;
    idx = hay.indexOf(needle, idx + needle.length);
  }
  $("findCount").textContent = count > 0 ? `${Math.max(1, curRank)} / ${count}` : "0 / 0";
}

function openFindBar(prefill = "") {
  state.findOpen = true;
  $("findBar").classList.add("open");
  $("btnFind").classList.add("is-active");
  if (prefill) {
    $("searchInput").value = prefill;
    state.findQuery = prefill;
  } else {
    const sel = editorView.state.selection.main;
    if (!sel.empty) {
      const txt = editorView.state.sliceDoc(sel.from, sel.to);
      if (!txt.includes("\n") && txt.length <= 80) {
        $("searchInput").value = txt;
        state.findQuery = txt;
      }
    }
  }
  $("searchInput").focus();
  if (prefill === ":") {
    $("searchInput").setSelectionRange(1, 1);
  } else {
    $("searchInput").select();
  }
  updateFindStats();
}

function closeFindBar() {
  state.findOpen = false;
  $("findBar").classList.remove("open");
  $("btnFind").classList.remove("is-active");
  editorView.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) });
  editorView.focus();
}

/* ==================== SIDEBAR, TABS & OUTLINE ==================== */

function fileIconSvg(filename) {
  if (filename.endsWith(".bib")) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>`;
  }
  if (filename.endsWith(".sty") || filename.endsWith(".cls") || filename.endsWith(".bst")) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="8" y1="13" x2="16" y2="13"></line><line x1="8" y1="17" x2="13" y2="17"></line></svg>`;
}

function renderFilesAndTabs() {
  const dirty = isDirty();
  $("activeFileName").textContent = state.activeFile || "—";
  $("dirtyDot").classList.toggle("visible", dirty);

  const list = $("fileList");
  const quickList = $("quickFileList");
  list.innerHTML = "";
  quickList.innerHTML = "";

  if (!state.files.length) {
    const emptyMsg = `<div class="empty-hint">${state.paperDir ? "No LaTeX files found" : "Open a folder to begin"}</div>`;
    list.innerHTML = emptyMsg;
    quickList.innerHTML = emptyMsg;
  } else {
    for (const fn of state.files) {
      const isMain = fn === state.mainFile;
      const html = `${fileIconSvg(fn)}<span class="file-item-name">${escapeHtml(fn)}</span>${
        fn === state.activeFile && dirty
          ? '<span class="file-dirty-dot" title="Unsaved changes"></span>'
          : isMain
            ? '<span class="file-badge">main</span>'
            : ""
      }`;

      const btn = document.createElement("button");
      btn.className = "file-item" + (fn === state.activeFile ? " active" : "");
      btn.title = fn;
      btn.innerHTML = html;
      btn.onclick = () => switchFile(fn);
      list.appendChild(btn);

      const qBtn = document.createElement("button");
      qBtn.className = "file-item" + (fn === state.activeFile ? " active" : "");
      qBtn.title = fn;
      qBtn.innerHTML = html;
      qBtn.onclick = () => {
        closeAllPopovers();
        switchFile(fn);
      };
      quickList.appendChild(qBtn);
    }
  }

  $("popoverMainInfo").textContent = `Main: ${state.mainFile}`;
  $("popoverFileCount").textContent = `${state.files.length} files`;
}

function renderOutline() {
  const list = $("outlineList");
  list.innerHTML = "";
  if (!state.outline.length) {
    list.innerHTML = '<div class="empty-hint">No sections in file</div>';
    return;
  }
  for (const item of state.outline) {
    const row = document.createElement("button");
    row.className = `outline-item lvl-${item.level}`;
    row.dataset.line = String(item.line);
    row.title = `Line ${item.line}: ${item.title}`;
    row.innerHTML = `<span class="ol-title">${escapeHtml(item.title)}</span><span class="ol-line">${item.line}</span>`;
    row.onclick = () => {
      ensureCodeVisible();
      jumpToLine(item.line, true);
      if (window.innerWidth < 960) {
        state.sidebarOpen = false;
        applySidebar();
      }
    };
    list.appendChild(row);
  }
  updateActiveOutlineHighlight();
}

function updateActiveOutlineHighlight() {
  if (!state.outline.length) return;
  let current = null;
  for (const item of state.outline) {
    if (item.line <= state.activeLine) current = item.line;
    else break;
  }
  $("outlineList")
    .querySelectorAll(".outline-item")
    .forEach((el) => {
      el.classList.toggle("active", Number(el.dataset.line) === current);
    });
}

/* ==================== DIAGNOSTICS DRAWER ==================== */

function renderLogs() {
  const drawer = $("logDrawer");
  drawer.classList.toggle("open", state.showLogs);

  const totalCount = state.diagnostics.length;
  $("tabProblemsCount").textContent = String(totalCount);
  $("tabProblems").classList.toggle("active", state.logTab === "problems");
  $("tabBuildLog").classList.toggle("active", state.logTab === "log");

  const probView = $("logProblemsView");
  const tailView = $("logTailView");
  probView.style.display = state.logTab === "problems" ? "block" : "none";
  tailView.style.display = state.logTab === "log" ? "block" : "none";

  $("btnAskFix").classList.toggle("visible", state.hostCaps.message && totalCount > 0);

  if (totalCount === 0) {
    probView.innerHTML =
      '<div class="diag-empty"><span class="diag-empty-dot"></span><span>No LaTeX errors or warnings detected.</span></div>';
  } else {
    const list = document.createElement("div");
    list.className = "diag-list";
    for (const d of state.diagnostics) {
      const btn = document.createElement("button");
      btn.className = `diag-row sev-${d.severity === "error" ? "error" : "warning"}`;
      const detailHtml = d.detail ? `<div class="diag-detail">${escapeHtml(d.detail)}</div>` : "";
      const fileBadge =
        d.file && d.file !== state.mainFile
          ? `<span class="diag-file-pill" title="${escapeHtml(d.file)}">${escapeHtml(d.file)}</span>`
          : d.file
            ? `<span class="diag-file-pill" title="${escapeHtml(d.file)}">${escapeHtml(d.file.split("/").pop())}</span>`
            : "";
      const linePill = d.line ? `<span class="diag-line-pill">L${d.line}</span>` : "";
      btn.innerHTML = `
        <span class="diag-sev-dot"></span>
        <div class="diag-main">
          <div class="diag-msg">${escapeHtml(d.message)}</div>
          ${detailHtml}
        </div>
        <div class="diag-badges">${fileBadge}${linePill}</div>
      `;
      btn.onclick = async () => {
        ensureCodeVisible();
        const targetFile = d.file && state.files.includes(d.file) ? d.file : null;
        if (targetFile && targetFile !== state.activeFile) {
          await switchFile(targetFile);
        }
        if (d.line) jumpToLine(d.line, true);
      };
      list.appendChild(btn);
    }
    probView.innerHTML = "";
    probView.appendChild(list);
  }

  tailView.textContent = state.logTail || "Run Compile to inspect TeX compiler output.";
}

/* ==================== LAYOUT, SIDEBAR & POPOVERS ==================== */

function closeAllPopovers() {
  $("projectPopover").classList.remove("open");
  $("btnProject").classList.remove("open");
  $("btnProject").setAttribute("aria-expanded", "false");
  $("filePopover").classList.remove("open");
  $("btnFileSwitch").classList.remove("open");
  $("btnFileSwitch").setAttribute("aria-expanded", "false");
  $("morePopover").classList.remove("open");
  $("btnMore").setAttribute("aria-expanded", "false");
}

function renderRecentDirs() {
  const wrap = $("recentDirsWrap");
  const list = $("recentDirsList");
  if (!wrap || !list) return;
  const dirs = Array.isArray(state.recentDirs) ? state.recentDirs : [];
  if (!dirs.length) {
    wrap.style.display = "none";
    list.innerHTML = "";
    return;
  }
  wrap.style.display = "flex";
  list.innerHTML = "";
  for (const dir of dirs) {
    const name = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
    const btn = document.createElement("button");
    btn.className = "recent-dir-item" + (dir === state.paperDir ? " active" : "");
    btn.title = dir;
    btn.innerHTML = `<span class="recent-dir-name">${escapeHtml(name)}</span><span class="recent-dir-path">${escapeHtml(dir)}</span>`;
    btn.onclick = () => {
      closeAllPopovers();
      if (dir !== state.paperDir) loadState(dir, "", true);
    };
    list.appendChild(btn);
  }
}

let savePrefsTimer = null;
function scheduleSavePrefs() {
  clearTimeout(savePrefsTimer);
  savePrefsTimer = setTimeout(async () => {
    try {
      await app.callServerTool({
        name: "ls_save_prefs",
        arguments: {
          wordWrap: state.wordWrap,
          mathPreviewEnabled: state.mathPreviewEnabled,
          paperDim: state.paperDim,
          splitRatio: state.splitRatio,
          enginePref: state.enginePref,
          autoCompileOnSave: state.autoCompileOnSave,
          livePreview: state.livePreview,
          liveDelayMs: state.liveDelayMs,
        },
      });
    } catch {
      // ignore silent pref save errors
    }
  }, 240);
}

function formatDelayLabel(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function syncPrefsUI() {
  const wrapState = $("menuWrapState");
  if (wrapState) wrapState.textContent = state.wordWrap ? "On" : "Off";
  const mathState = $("menuMathPreviewState");
  if (mathState) mathState.textContent = state.mathPreviewEnabled ? "On" : "Off";
  const engineState = $("menuEngineState");
  if (engineState) engineState.textContent = ENGINE_LABELS[state.enginePref] || "Auto";
  const liveState = $("menuLivePreviewState");
  if (liveState) liveState.textContent = state.livePreview ? "On" : "Off";
  const delayState = $("menuLiveDelayState");
  if (delayState) delayState.textContent = formatDelayLabel(state.liveDelayMs);
  const liveBtn = $("btnLiveToggle");
  if (liveBtn) {
    liveBtn.classList.toggle("is-active", state.livePreview);
    liveBtn.setAttribute("aria-pressed", String(state.livePreview));
  }
  $("pdfPane").classList.toggle("paper-dim", state.paperDim);
  $("btnPaperDim").classList.toggle("is-active", state.paperDim);
}

function applyPrefs(prefs) {
  if (!prefs || typeof prefs !== "object") return;
  if (typeof prefs.wordWrap === "boolean") {
    state.wordWrap = prefs.wordWrap;
    applyWordWrap();
  }
  if (typeof prefs.mathPreviewEnabled === "boolean") {
    state.mathPreviewEnabled = prefs.mathPreviewEnabled;
    editorView.dispatch({ effects: toggleMathPreviewEffect.of(state.mathPreviewEnabled) });
  }
  if (typeof prefs.paperDim === "boolean") {
    state.paperDim = prefs.paperDim;
  }
  if (typeof prefs.splitRatio === "number" && Number.isFinite(prefs.splitRatio)) {
    state.splitRatio = Math.max(0.24, Math.min(0.76, prefs.splitRatio));
    applyLayout();
  }
  if (typeof prefs.enginePref === "string" && ENGINE_ORDER.includes(prefs.enginePref)) {
    state.enginePref = prefs.enginePref;
  }
  if (typeof prefs.autoCompileOnSave === "boolean") {
    state.autoCompileOnSave = prefs.autoCompileOnSave;
  }
  if (typeof prefs.livePreview === "boolean") {
    state.livePreview = prefs.livePreview;
  }
  if (typeof prefs.liveDelayMs === "number" && Number.isFinite(prefs.liveDelayMs)) {
    state.liveDelayMs = Math.max(500, Math.min(5000, Math.round(prefs.liveDelayMs)));
  }
  syncPrefsUI();
}

function applySidebar() {
  $("sidebar").classList.toggle("collapsed", !state.sidebarOpen);
  $("btnSidebar").classList.toggle("is-active", state.sidebarOpen);
}

function applySidebarTab() {
  const isFiles = state.sidebarTab === "files";
  $("tabSideFiles").classList.toggle("active", isFiles);
  $("tabSideFiles").setAttribute("aria-selected", String(isFiles));
  $("tabSideOutline").classList.toggle("active", !isFiles);
  $("tabSideOutline").setAttribute("aria-selected", String(!isFiles));
  $("sideFilesPanel").style.display = isFiles ? "block" : "none";
  $("sideOutlinePanel").style.display = isFiles ? "none" : "block";
  $("btnNewFile").style.visibility = isFiles ? "visible" : "hidden";
  if (!isFiles) $("newFileBox").classList.remove("open");
}

function applyWordWrap() {
  editorView.dispatch({
    effects: wrapCompartment.reconfigure(state.wordWrap ? EditorView.lineWrapping : []),
  });
  const label = $("menuWrapState");
  if (label) label.textContent = state.wordWrap ? "On" : "Off";
}

function ensureCodeVisible() {
  if (!state.showCode) {
    state.showCode = true;
    applyLayout();
  }
}

function ensurePdfVisible() {
  if (!state.showPdf) {
    state.showPdf = true;
    applyLayout();
    applyZoomRelayout();
  }
}

function applyLayout() {
  const srcPane = $("sourcePane");
  const pdfPane = $("pdfPane");
  const divider = $("splitDivider");

  // Guard: never hide both panes
  if (!state.showCode && !state.showPdf) {
    state.showCode = true;
    state.showPdf = true;
  }

  $("btnToggleCode").classList.toggle("is-active", state.showCode);
  $("btnTogglePdf").classList.toggle("is-active", state.showPdf);

  if (state.showCode && !state.showPdf) {
    srcPane.style.display = "flex";
    srcPane.style.flex = "1 1 100%";
    pdfPane.style.display = "none";
    divider.style.display = "none";
  } else if (!state.showCode && state.showPdf) {
    srcPane.style.display = "none";
    pdfPane.style.display = "flex";
    pdfPane.style.flex = "1 1 100%";
    divider.style.display = "none";
  } else {
    srcPane.style.display = "flex";
    pdfPane.style.display = "flex";
    divider.style.display = "block";
    srcPane.style.flex = `0 0 ${(state.splitRatio * 100).toFixed(2)}%`;
    pdfPane.style.flex = "1 1 0%";
  }
}

/* ==================== OFFLINE VECTOR PDF.JS VIEWER ==================== */

function renderPdfEmpty(title, desc) {
  if (state.pageObserver) {
    state.pageObserver.disconnect();
    state.pageObserver = null;
  }
  state.visiblePages.clear();
  state.renderedPagesOrder = [];
  state.pageCount = 0;
  state.pageSlots = [];
  $("pageTotal").textContent = "/ 0";
  $("pageJumpInput").value = "0";
  $("pdfPages").innerHTML = `
    <div class="pdf-empty">
      <div class="pdf-empty-icon">
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
          <polyline points="14 2 14 8 20 8"></polyline>
        </svg>
      </div>
      <div class="pdf-empty-title">${escapeHtml(title)}</div>
      <div class="pdf-empty-desc">${desc}</div>
    </div>`;
}

function computeTargetScale(baseWidthPt) {
  if (state.zoomMode === "manual") {
    return Math.max(0.45, Math.min(3.0, state.manualScale));
  }
  const scroller = $("pdfPages");
  const availW = Math.max(240, (scroller.clientWidth || 520) - 42);
  return Math.max(0.45, Math.min(2.4, availW / baseWidthPt));
}

function updateZoomLabel() {
  $("zoomLabel").textContent =
    state.zoomMode === "fit" ? "Fit" : `${Math.round(state.currentScale * 100)}%`;
}

async function fetchPdfBytesChunked() {
  const firstRes = await app.callServerTool({
    name: "ls_get_pdf_chunk",
    arguments: { paperDir: state.paperDir, mainFile: state.mainFile, chunkIndex: 0 },
  });
  const first = firstRes?.structuredContent;
  if (!first?.ok) {
    throw new Error(first?.error || "Could not load PDF");
  }
  const totalChunks = first.totalChunks || 1;
  const chunks = new Array(totalChunks);
  chunks[0] = base64ToUint8Array(first.chunkBase64);

  if (totalChunks > 1) {
    const queue = Array.from({ length: totalChunks - 1 }, (_, i) => i + 1);
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length > 0) {
        const idx = queue.shift();
        const res = await app.callServerTool({
          name: "ls_get_pdf_chunk",
          arguments: { paperDir: state.paperDir, mainFile: state.mainFile, chunkIndex: idx },
        });
        const sc = res?.structuredContent;
        if (!sc?.ok) throw new Error(sc?.error || `Chunk ${idx} failed`);
        chunks[idx] = base64ToUint8Array(sc.chunkBase64);
      }
    });
    await Promise.all(workers);
  }

  const full = new Uint8Array(first.totalBytes);
  let offset = 0;
  for (const c of chunks) {
    full.set(c, offset);
    offset += c.length;
  }
  return { bytes: full, mtimeMs: first.mtimeMs || 0 };
}

function evictFarPages(keepPage) {
  while (state.renderedPagesOrder.length > MAX_RENDERED_PAGES) {
    const candidateIdx = state.renderedPagesOrder.findIndex(
      (p) => !state.visiblePages.has(p) && Math.abs(p - keepPage) > 2
    );
    if (candidateIdx === -1) break;
    const pageNum = state.renderedPagesOrder.splice(candidateIdx, 1)[0];
    const slot = state.pageSlots[pageNum - 1];
    if (!slot) continue;
    slot.canvas.width = 0;
    slot.canvas.height = 0;
    if (slot.textLayer) {
      try {
        slot.textLayer.cancel();
      } catch {}
      slot.textLayer = null;
    }
    slot.textLayerDiv.replaceChildren();
    slot.renderedScale = 0;
  }
}

async function renderPageSlot(slot, gen) {
  if (!state.pdfDoc || gen !== state.pdfRenderGen) return;
  const targetScale = state.currentScale;
  if (Math.abs(slot.renderedScale - targetScale) < 0.005) return;

  try {
    const pdfPage = await state.pdfDoc.getPage(slot.pageNum);
    if (gen !== state.pdfRenderGen) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    const viewport = pdfPage.getViewport({ scale: targetScale });
    const renderViewport = pdfPage.getViewport({ scale: targetScale * dpr });

    const targetW = Math.max(1, Math.floor(renderViewport.width));
    const targetH = Math.max(1, Math.floor(renderViewport.height));

    // Double-buffer render offscreen to avoid any blank/white flash during live updates
    const offscreen = document.createElement("canvas");
    offscreen.width = targetW;
    offscreen.height = targetH;
    const offCtx = offscreen.getContext("2d");
    await pdfPage.render({ canvasContext: offCtx, viewport: renderViewport }).promise;
    if (gen !== state.pdfRenderGen) return;

    // Atomic single-frame swap onto visible canvas
    slot.widthPx = Math.round(viewport.width);
    slot.heightPx = Math.round(viewport.height);
    slot.wrapper.style.width = `${slot.widthPx}px`;
    slot.wrapper.style.height = `${slot.heightPx}px`;
    if (slot.canvas.width !== targetW || slot.canvas.height !== targetH) {
      slot.canvas.width = targetW;
      slot.canvas.height = targetH;
    }
    const ctx = slot.canvas.getContext("2d");
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(offscreen, 0, 0);

    // Fetch & render selectable text layer cleanly, swapping only when ready
    const textContent = await pdfPage.getTextContent();
    if (gen !== state.pdfRenderGen) return;

    const tmpLayer = document.createElement("div");
    tmpLayer.style.setProperty("--scale-factor", String(targetScale));
    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container: tmpLayer,
      viewport,
    });
    await textLayer.render();
    if (gen !== state.pdfRenderGen) return;

    if (slot.textLayer) {
      try {
        slot.textLayer.cancel();
      } catch {}
    }
    slot.textLayerDiv.style.setProperty("--scale-factor", String(targetScale));
    slot.textLayerDiv.replaceChildren(...tmpLayer.childNodes);
    slot.textLayer = textLayer;
    slot.renderedScale = targetScale;

    const prevIdx = state.renderedPagesOrder.indexOf(slot.pageNum);
    if (prevIdx !== -1) state.renderedPagesOrder.splice(prevIdx, 1);
    state.renderedPagesOrder.push(slot.pageNum);
    evictFarPages(slot.pageNum);
  } catch {
    // Ignore transient cancel/destroy errors during reload
  }
}

async function pumpRenderQueue(gen) {
  if (state.renderQueueRunning) return;
  state.renderQueueRunning = true;
  try {
    while (gen === state.pdfRenderGen) {
      const candidates = [];
      for (const p of state.visiblePages) {
        const s = state.pageSlots[p - 1];
        if (s && Math.abs(s.renderedScale - state.currentScale) >= 0.005) {
          candidates.push(s);
        }
      }
      if (candidates.length === 0) break;
      candidates.sort((a, b) => Math.abs(a.pageNum - state.currentPage) - Math.abs(b.pageNum - state.currentPage));
      await renderPageSlot(candidates[0], gen);
    }
  } finally {
    state.renderQueueRunning = false;
  }
}

function attachPageObserver(gen) {
  if (state.pageObserver) state.pageObserver.disconnect();
  const root = $("pdfPages");
  state.visiblePages.clear();
  state.pageObserver = new IntersectionObserver(
    (entries) => {
      let bestVisible = null;
      for (const e of entries) {
        const p = Number(e.target.dataset.page || 0);
        if (!p) continue;
        if (e.isIntersecting) {
          state.visiblePages.add(p);
          if (!bestVisible || e.intersectionRatio > bestVisible.intersectionRatio) {
            bestVisible = { p, intersectionRatio: e.intersectionRatio };
          }
        } else {
          state.visiblePages.delete(p);
        }
      }
      if (bestVisible && bestVisible.p !== state.currentPage) {
        state.currentPage = bestVisible.p;
        $("pageJumpInput").value = String(bestVisible.p);
      }
      pumpRenderQueue(gen);
    },
    { root, rootMargin: "240px 0px", threshold: [0.01, 0.25, 0.6] }
  );
  for (const slot of state.pageSlots) {
    state.pageObserver.observe(slot.wrapper);
  }
}

function createPageSlot(p, vp, totalPages) {
  const wPx = Math.round(vp.width * state.currentScale);
  const hPx = Math.round(vp.height * state.currentScale);

  const wrapper = document.createElement("div");
  wrapper.className = "pdf-page-card";
  wrapper.id = `pdf-page-${p}`;
  wrapper.dataset.page = String(p);
  wrapper.style.width = `${wPx}px`;
  wrapper.style.height = `${hPx}px`;

  const canvas = document.createElement("canvas");
  canvas.className = "pdf-page-canvas";
  wrapper.appendChild(canvas);

  const textLayerDiv = document.createElement("div");
  textLayerDiv.className = "textLayer";
  wrapper.appendChild(textLayerDiv);

  const hlLayer = document.createElement("div");
  hlLayer.className = "synctex-hl-layer";
  wrapper.appendChild(hlLayer);

  const badge = document.createElement("div");
  badge.className = "pdf-page-badge";
  badge.textContent = `${p} / ${totalPages}`;
  wrapper.appendChild(badge);

  const slot = {
    pageNum: p,
    wrapper,
    canvas,
    textLayerDiv,
    hlLayer,
    badge,
    baseWidth: vp.width,
    baseHeight: vp.height,
    widthPx: wPx,
    heightPx: hPx,
    renderedScale: 0,
    textLayer: null,
  };

  // Reverse SyncTeX on Ctrl/Cmd+Click or Double-Click
  wrapper.addEventListener("click", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.button === 0) {
      ev.preventDefault();
      runReverseSyncFromEvent(slot, ev);
    }
  });
  wrapper.addEventListener("dblclick", (ev) => {
    const sel = window.getSelection();
    if (sel && sel.toString().trim().length > 0) return;
    runReverseSyncFromEvent(slot, ev);
  });

  return slot;
}

async function loadPdfDocument(preserveScroll = true) {
  if (!state.paperDir) {
    renderPdfEmpty(
      "Open a LaTeX folder",
      'Choose your local paper directory to start editing and previewing.<br/><button id="btnEmptyBrowse" class="empty-browse-btn" type="button">Browse folder…</button>'
    );
    const b = $("btnEmptyBrowse");
    if (b) b.onclick = () => pickFolderDialog();
    return;
  }
  if (!state.dirExists) {
    renderPdfEmpty(
      "Folder not found",
      'The configured directory could not be found on disk.<br/><button id="btnEmptyBrowse" class="empty-browse-btn" type="button">Browse folder…</button>'
    );
    const b = $("btnEmptyBrowse");
    if (b) b.onclick = () => pickFolderDialog();
    return;
  }
  if (!state.pdfExists) {
    renderPdfEmpty(
      "No compiled preview",
      "Click <strong>Compile</strong> (or press Ctrl+Shift+S) to build your PDF with SyncTeX."
    );
    return;
  }

  const scroller = $("pdfPages");
  const prevScrollRatio =
    preserveScroll && scroller.scrollHeight > 0 ? scroller.scrollTop / scroller.scrollHeight : 0;
  const gen = ++state.pdfRenderGen;

  try {
    const { bytes, mtimeMs } = await fetchPdfBytesChunked();
    if (gen !== state.pdfRenderGen) return;

    // Parse new PDF completely BEFORE mutating DOM or destroying old document
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const newDoc = await pdfjsLib.getDocument({ data: copy }).promise;
    if (gen !== state.pdfRenderGen) {
      newDoc.destroy().catch(() => {});
      return;
    }

    const firstPage = await newDoc.getPage(1);
    const firstVp = firstPage.getViewport({ scale: 1 });
    const nextScale = computeTargetScale(firstVp.width);
    const canUpdateInPlace = preserveScroll && state.pageSlots.length > 0;

    state.pdfMtimeMs = mtimeMs;
    state.pdfSizeBytes = bytes.byteLength;
    const oldDoc = state.pdfDoc;
    state.pdfDoc = newDoc;
    state.pageCount = newDoc.numPages;
    state.currentScale = nextScale;
    state.renderedPagesOrder = [];
    updateZoomLabel();

    $("pageTotal").textContent = `/ ${newDoc.numPages}`;
    state.currentPage = Math.max(1, Math.min(state.currentPage, newDoc.numPages));
    $("pageJumpInput").value = String(state.currentPage);

    if (canUpdateInPlace) {
      const oldCount = state.pageSlots.length;
      const keepCount = Math.min(oldCount, newDoc.numPages);

      // Reuse existing DOM cards & canvases intact (zero white flash!)
      for (let p = 1; p <= keepCount; p++) {
        const vp = p === 1 ? firstVp : (await newDoc.getPage(p)).getViewport({ scale: 1 });
        if (gen !== state.pdfRenderGen) return;
        const slot = state.pageSlots[p - 1];
        slot.baseWidth = vp.width;
        slot.baseHeight = vp.height;
        slot.widthPx = Math.round(vp.width * nextScale);
        slot.heightPx = Math.round(vp.height * nextScale);
        slot.wrapper.style.width = `${slot.widthPx}px`;
        slot.wrapper.style.height = `${slot.heightPx}px`;
        if (slot.badge) slot.badge.textContent = `${p} / ${newDoc.numPages}`;
        // Mark stale so pumpRenderQueue swaps in the freshly rendered offscreen canvas
        slot.renderedScale = 0;
      }

      if (newDoc.numPages > oldCount) {
        for (let p = oldCount + 1; p <= newDoc.numPages; p++) {
          const vp = p === 1 ? firstVp : (await newDoc.getPage(p)).getViewport({ scale: 1 });
          if (gen !== state.pdfRenderGen) return;
          const slot = createPageSlot(p, vp, newDoc.numPages);
          scroller.appendChild(slot.wrapper);
          state.pageSlots.push(slot);
          if (state.pageObserver) state.pageObserver.observe(slot.wrapper);
        }
      } else if (newDoc.numPages < oldCount) {
        const removed = state.pageSlots.splice(newDoc.numPages);
        for (const slot of removed) {
          if (state.pageObserver) state.pageObserver.unobserve(slot.wrapper);
          state.visiblePages.delete(slot.pageNum);
          if (slot.textLayer) {
            try {
              slot.textLayer.cancel();
            } catch {}
          }
          slot.wrapper.remove();
        }
      }

      // Ensure active observer uses latest generation token
      attachPageObserver(gen);
      const targetSlot = state.pageSlots[state.currentPage - 1] || state.pageSlots[0];
      if (targetSlot) state.visiblePages.add(targetSlot.pageNum);
      pumpRenderQueue(gen);
    } else {
      state.pageSlots = [];
      scroller.innerHTML = "";
      for (let p = 1; p <= newDoc.numPages; p++) {
        const vp = p === 1 ? firstVp : (await newDoc.getPage(p)).getViewport({ scale: 1 });
        if (gen !== state.pdfRenderGen) return;
        const slot = createPageSlot(p, vp, newDoc.numPages);
        scroller.appendChild(slot.wrapper);
        state.pageSlots.push(slot);
      }

      if (preserveScroll && prevScrollRatio > 0) {
        scroller.scrollTop = Math.round(prevScrollRatio * scroller.scrollHeight);
      }

      attachPageObserver(gen);
      const targetSlot = state.pageSlots[state.currentPage - 1] || state.pageSlots[0];
      if (targetSlot) {
        state.visiblePages.add(targetSlot.pageNum);
        pumpRenderQueue(gen);
      }
    }

    if (oldDoc && oldDoc !== newDoc) {
      oldDoc.destroy().catch(() => {});
    }
  } catch (err) {
    if (!preserveScroll || state.pageSlots.length === 0) {
      renderPdfEmpty("Failed to render PDF", escapeHtml(err.message || String(err)));
    }
  }
}

function applyZoomRelayout() {
  if (!state.pageSlots.length) return;
  const firstSlot = state.pageSlots[0];
  const nextScale = computeTargetScale(firstSlot.baseWidth);
  if (Math.abs(nextScale - state.currentScale) < 0.01) {
    updateZoomLabel();
    return;
  }

  const scroller = $("pdfPages");
  const ratio = scroller.scrollHeight > 0 ? scroller.scrollTop / scroller.scrollHeight : 0;
  state.currentScale = nextScale;
  updateZoomLabel();

  for (const slot of state.pageSlots) {
    slot.widthPx = Math.round(slot.baseWidth * nextScale);
    slot.heightPx = Math.round(slot.baseHeight * nextScale);
    slot.wrapper.style.width = `${slot.widthPx}px`;
    slot.wrapper.style.height = `${slot.heightPx}px`;
  }
  scroller.scrollTop = Math.round(ratio * scroller.scrollHeight);
  pumpRenderQueue(state.pdfRenderGen);
}

function scrollToPdfPage(pageNum) {
  if (!state.pageSlots.length) return;
  const clamped = Math.max(1, Math.min(state.pageSlots.length, Number(pageNum) || 1));
  state.currentPage = clamped;
  $("pageJumpInput").value = String(clamped);
  const slot = state.pageSlots[clamped - 1];
  if (slot) {
    slot.wrapper.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

/* ==================== BIDIRECTIONAL SYNCTEX ==================== */

async function runForwardSync(line, col = 1) {
  if (!state.paperDir || !state.pdfExists) {
    showToast("Compile PDF first to enable SyncTeX");
    return;
  }
  ensurePdfVisible();
  const ln = line || state.activeLine || 1;
  const column = col || state.activeCol || 1;
  try {
    const res = await app.callServerTool({
      name: "ls_synctex_forward",
      arguments: {
        paperDir: state.paperDir,
        mainFile: state.mainFile,
        activeFile: state.activeFile || state.mainFile,
        line: ln,
        column,
      },
    });
    const sc = res?.structuredContent;
    if (!sc?.ok || !sc.boxes?.length) {
      showToast(sc?.error || "No SyncTeX position for this line");
      return;
    }

    const slot = state.pageSlots[sc.page - 1];
    if (!slot) return;
    slot.wrapper.scrollIntoView({ behavior: "smooth", block: "center" });
    state.currentPage = sc.page;
    $("pageJumpInput").value = String(sc.page);

    slot.hlLayer.replaceChildren();
    const sx = slot.widthPx / slot.baseWidth;
    const sy = slot.heightPx / slot.baseHeight;
    for (const b of sc.boxes.slice(0, 6)) {
      const box = document.createElement("div");
      box.className = "synctex-hl-box";
      const left = Math.max(0, b.h * sx - 2);
      const top = Math.max(0, (b.v - b.height) * sy - 2);
      const width = Math.max(30, b.w * sx + 4);
      const height = Math.max(14, (b.height + 4) * sy);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      slot.hlLayer.appendChild(box);
    }
    setTimeout(() => slot.hlLayer.replaceChildren(), 2400);
  } catch (err) {
    showToast(`SyncTeX error: ${err.message}`);
  }
}

async function runReverseSyncFromEvent(slot, ev) {
  const rect = slot.wrapper.getBoundingClientRect();
  const xPt = ((ev.clientX - rect.left) / rect.width) * slot.baseWidth;
  const yPt = ((ev.clientY - rect.top) / rect.height) * slot.baseHeight;
  try {
    const res = await app.callServerTool({
      name: "ls_synctex_reverse",
      arguments: {
        paperDir: state.paperDir,
        mainFile: state.mainFile,
        page: slot.pageNum,
        x: xPt,
        y: yPt,
      },
    });
    const sc = res?.structuredContent;
    if (!sc?.ok) {
      showToast(sc?.error || "No source mapping found here");
      return;
    }
    ensureCodeVisible();
    const targetFile = sc.relFile && state.files.includes(sc.relFile) ? sc.relFile : null;
    if (targetFile && targetFile !== state.activeFile) {
      await switchFile(targetFile);
    }
    jumpToLine(sc.line || 1, true);
    showToast(`Synced to ${targetFile || state.activeFile}:${sc.line}`);
  } catch (err) {
    showToast(`SyncTeX error: ${err.message}`);
  }
}

/* ==================== PDF SELECTION QUOTE & COMMENT ==================== */

function hidePdfSelectionBar() {
  $("pdfSelectionBar").classList.remove("open");
}

function hideCommentPopover() {
  $("pdfCommentPopover").classList.remove("open");
}

function handlePdfSelectionChange() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) {
    hidePdfSelectionBar();
    return;
  }
  const text = sel.toString().trim();
  if (!text) {
    hidePdfSelectionBar();
    return;
  }
  const anchorNode = sel.anchorNode;
  const el = anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement;
  const card = el?.closest?.(".pdf-page-card");
  if (!card) {
    hidePdfSelectionBar();
    return;
  }
  const pageNum = Number(card.dataset.page || 1);
  const slot = state.pageSlots[pageNum - 1];
  if (!slot) return;

  const range = sel.getRangeAt(0);
  const selRect = range.getBoundingClientRect();
  const cardRect = slot.wrapper.getBoundingClientRect();
  const midX = selRect.left + selRect.width / 2;
  const midY = selRect.top + selRect.height / 2;
  const xPt = ((midX - cardRect.left) / cardRect.width) * slot.baseWidth;
  const yPt = ((midY - cardRect.top) / cardRect.height) * slot.baseHeight;

  state.pendingPdfSel = { page: pageNum, xPt, yPt, text, rect: selRect };

  const bar = $("pdfSelectionBar");
  const top = Math.max(8, selRect.top - 38);
  const left = Math.max(8, Math.min(window.innerWidth - 170, selRect.left + selRect.width / 2 - 75));
  bar.style.top = `${top}px`;
  bar.style.left = `${left}px`;
  bar.classList.add("open");
}

async function resolvePdfSelSource(selInfo) {
  let loc = `PDF p.${selInfo.page}`;
  try {
    const res = await app.callServerTool({
      name: "ls_synctex_reverse",
      arguments: {
        paperDir: state.paperDir,
        mainFile: state.mainFile,
        page: selInfo.page,
        x: selInfo.xPt,
        y: selInfo.yPt,
      },
    });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      const f = sc.relFile || sc.file;
      loc = `${f}:${sc.line} (p.${selInfo.page})`;
    }
  } catch {}
  return loc;
}

async function quotePdfSelection() {
  const info = state.pendingPdfSel;
  if (!info) return;
  hidePdfSelectionBar();
  const loc = await resolvePdfSelSource(info);
  const snippet = info.text.length > 900 ? `${info.text.slice(0, 900)}…` : info.text;

  if (state.hostCaps.updateModelContext) {
    try {
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text: `Quoted from LaTeX Studio (${joinDisplayPath(state.paperDir, loc)}):\n> ${snippet.replace(/\n/g, "\n> ")}`,
            _meta: { "com.google.antigravity/ui": { label: loc } },
          },
        ],
      });
      showToast(`Quoted ${loc} to chat`);
      return;
    } catch {}
  }
  try {
    await navigator.clipboard.writeText(`[${loc}] ${snippet}`);
    showToast(`Copied quote (${loc})`);
  } catch {
    showToast("Quote unavailable");
  }
}

async function openCommentPopover() {
  const info = state.pendingPdfSel;
  if (!info) return;
  hidePdfSelectionBar();
  const loc = await resolvePdfSelSource(info);
  info.loc = loc;
  $("pdfCommentMeta").textContent = loc;
  $("pdfCommentInput").value = "";
  const pop = $("pdfCommentPopover");
  const top = Math.max(12, Math.min(window.innerHeight - 190, info.rect.bottom + 8));
  const left = Math.max(12, Math.min(window.innerWidth - 316, info.rect.left));
  pop.style.top = `${top}px`;
  pop.style.left = `${left}px`;
  pop.classList.add("open");
  $("pdfCommentInput").focus();
}

async function submitPdfComment() {
  const info = state.pendingPdfSel;
  const note = $("pdfCommentInput").value.trim();
  if (!info || !note) return;
  hideCommentPopover();
  const loc = info.loc || `PDF p.${info.page}`;
  const snippet = info.text.length > 600 ? `${info.text.slice(0, 600)}…` : info.text;
  const prompt = `Regarding \`${joinDisplayPath(state.paperDir, loc)}\`:\n> ${snippet.replace(/\n/g, "\n> ")}\n\n${note}`;

  if (state.hostCaps.message) {
    try {
      await app.sendMessage({
        role: "user",
        content: [{ type: "text", text: prompt }],
      });
      showToast(`Sent comment (${loc})`);
      return;
    } catch {}
  }
  try {
    await navigator.clipboard.writeText(prompt);
    showToast("Copied comment to clipboard");
  } catch {
    showToast("Could not send comment");
  }
}

/* ==================== SERVER ACTIONS ==================== */

async function loadState(paperDir, activeFile, forcePdfReload = false) {
  setStatus("Loading…", "busy");
  const res = await app.callServerTool({
    name: "ls_get_state",
    arguments: {
      paperDir: paperDir !== undefined ? paperDir || undefined : state.paperDir || undefined,
      activeFile: activeFile || undefined,
    },
  });
  if (res?.structuredContent) {
    await applyProjectState(res.structuredContent, true, forcePdfReload);
  }
}

async function applyProjectState(sc, fetchPdf = true, forcePdfReload = false) {
  if (!sc || sc.error) {
    setStatus(sc?.error || "Load failed", "err");
    return;
  }
  const dirChanged = sc.paperDir !== state.paperDir;
  const pdfChanged = sc.pdfMtimeMs !== state.pdfMtimeMs || sc.pdfExists !== state.pdfExists;

  state.paperDir = sc.paperDir || "";
  state.dirExists = Boolean(sc.dirExists);
  state.projectName = sc.projectName || (state.paperDir ? state.paperDir.split(/[\\/]/).filter(Boolean).pop() : "LaTeX Studio");
  state.files = sc.files || [];
  state.mainFile = sc.mainFile || "main.tex";
  state.activeFile = sc.activeFile || (state.files[0] || "");
  state.outline = sc.outline || [];
  if (Array.isArray(sc.bibKeys)) state.bibKeys = sc.bibKeys;
  if (Array.isArray(sc.labels)) state.labels = sc.labels;
  if (sc.macros && typeof sc.macros === "object") state.macros = sc.macros;
  if (Array.isArray(sc.recentDirs)) state.recentDirs = sc.recentDirs;
  if (sc.prefs && typeof sc.prefs === "object") applyPrefs(sc.prefs);
  state.fileMtimeMs = sc.fileMtimeMs || 0;
  state.pdfExists = Boolean(sc.pdfExists);
  state.pdfSizeBytes = sc.pdfSizeBytes || 0;
  state.synctexExists = Boolean(sc.synctexExists);

  $("projectName").textContent = state.projectName;
  $("dirInput").value = state.paperDir;

  setEditorDoc(sc.content || "", state.activeFile);
  renderFilesAndTabs();
  renderRecentDirs();
  renderOutline();

  if (!state.paperDir) {
    setStatus("No folder", "idle");
  } else if (!state.dirExists) {
    setStatus("Folder not found", "err");
  } else {
    setStatus(state.pdfExists ? "Ready" : "Not built", state.pdfExists ? "ok" : "idle");
  }

  if (fetchPdf && (dirChanged || forcePdfReload || pdfChanged || !state.pdfDoc)) {
    await loadPdfDocument(!dirChanged);
  }
}

async function switchFile(filename) {
  if (!filename || filename === state.activeFile) return;
  if (isDirty()) {
    const saved = await saveActiveFile();
    if (!saved) {
      showToast("Save failed — stayed on current file");
      return;
    }
  }
  await loadState(state.paperDir, filename, false);
}

async function saveActiveFile(opts = {}) {
  if (!state.paperDir || !state.activeFile) return false;
  if (!opts.silent) setStatus("Saving…", "busy");
  const res = await app.callServerTool({
    name: "ls_save_file",
    arguments: { paperDir: state.paperDir, filename: state.activeFile, content: state.content },
  });
  const sc = res?.structuredContent;
  if (sc?.ok) {
    state.savedContent = state.content;
    if (sc.fileMtimeMs) state.fileMtimeMs = sc.fileMtimeMs;
    if (sc.outline) state.outline = sc.outline;
    if (Array.isArray(sc.bibKeys)) state.bibKeys = sc.bibKeys;
    if (Array.isArray(sc.labels)) state.labels = sc.labels;
    if (sc.macros && typeof sc.macros === "object") state.macros = sc.macros;
    renderFilesAndTabs();
    renderOutline();
    if (!opts.silent) setStatus(`Saved ${sc.savedAt}`, "ok");
    return true;
  }
  if (!opts.silent) setStatus(sc?.error || "Save failed", "err");
  return false;
}

async function createNewFile(filename) {
  const clean = filename.trim();
  if (!clean || !state.paperDir) return;
  setStatus("Creating…", "busy");
  const res = await app.callServerTool({
    name: "ls_create_file",
    arguments: { paperDir: state.paperDir, filename: clean },
  });
  const sc = res?.structuredContent;
  if (sc?.ok && sc.state) {
    await applyProjectState(sc.state, false);
    showToast(`Created ${sc.created}`);
    $("newFileBox").classList.remove("open");
    $("newFileInput").value = "";
  } else {
    setStatus(sc?.error || "Create failed", "err");
    showToast(sc?.error || "Could not create file");
  }
}

let liveCompileTimer = null;
function clearLiveCompileTimer() {
  if (liveCompileTimer) {
    clearTimeout(liveCompileTimer);
    liveCompileTimer = null;
  }
}

function scheduleLiveCompile(delayOverride) {
  if (!state.livePreview || !state.paperDir || !state.dirExists) return;
  clearLiveCompileTimer();
  const delay = Number.isFinite(delayOverride) ? delayOverride : state.liveDelayMs || 1200;
  liveCompileTimer = setTimeout(() => {
    liveCompileTimer = null;
    runLiveCompileIfReady();
  }, delay);
}

function runLiveCompileIfReady() {
  if (!state.livePreview || !state.paperDir || !state.dirExists) return;
  if (state.compiling) {
    state.pendingLiveCompile = true;
    return;
  }
  // Skip live compile mid-typing when syntax has unclosed braces/math/environments
  if (state.liveLintErrorCount > 0) {
    state.livePausedOnSyntax = true;
    setStatus("Waiting (syntax)", "idle");
    return;
  }
  state.livePausedOnSyntax = false;
  const isBib = state.activeFile && state.activeFile.toLowerCase().endsWith(".bib");
  compileNow({ live: true, fast: !isBib });
}

async function compileNow(opts = {}) {
  const isLive = Boolean(opts.live);
  if (!state.paperDir) {
    if (!isLive) showToast("Open a LaTeX folder first");
    return;
  }
  if (state.compiling) {
    if (!isLive) {
      state.pendingFullCompile = true;
      showToast("Full build queued…");
    } else {
      state.pendingLiveCompile = true;
    }
    return;
  }

  clearLiveCompileTimer();
  state.compiling = true;
  const btn = $("btnCompile");
  const liveBtn = $("btnLiveToggle");
  if (isLive) {
    if (liveBtn) liveBtn.classList.add("is-syncing");
  } else {
    btn.disabled = true;
    btn.classList.add("is-loading");
    $("compileLabel").textContent = "Compiling";
  }

  if (isDirty()) {
    await saveActiveFile({ silent: isLive });
  }
  setStatus(opts.runChktex ? "Checking…" : isLive ? "Live…" : "Compiling…", "busy");

  try {
    const res = await app.callServerTool({
      name: "ls_compile",
      arguments: {
        paperDir: state.paperDir,
        mainFile: state.mainFile,
        engine: state.enginePref || "auto",
        runChktex: Boolean(opts.runChktex),
        fast: Boolean(opts.fast),
      },
    });
    const sc = res?.structuredContent;
    state.diagnostics = Array.isArray(sc?.diagnostics) ? sc.diagnostics : [];
    state.logTail = sc?.logTail || "";
    state.synctexExists = Boolean(sc?.synctexExists);

    refreshEditorDiagnostics();
    renderLogs();

    const secs = sc?.durationMs ? `${(sc.durationMs / 1000).toFixed(1)}s` : "";
    if (sc?.success) {
      state.pdfExists = true;
      if (isLive) {
        setStatus(
          sc.warningCount > 0 ? `${sc.warningCount} warn` : `Live · ${secs}`,
          sc.warningCount > 0 ? "warn" : "ok"
        );
      } else {
        setStatus(
          sc.warningCount > 0 ? `${sc.warningCount} warn` : `Built ${secs}`,
          sc.warningCount > 0 ? "warn" : "ok"
        );
      }
      if (opts.runChktex && sc.warningCount > 0) {
        state.showLogs = true;
        state.logTab = "problems";
        renderLogs();
      }
      await loadPdfDocument(true);
    } else if (sc?.busy) {
      if (isLive) state.pendingLiveCompile = true;
      else {
        setStatus("Build in progress…", "busy");
        showToast("A compile is already running");
      }
    } else {
      // Preserve previous valid PDF on compile failure; never pop drawer during live typing
      setStatus(`${sc?.errorCount || 1} error${sc?.errorCount === 1 ? "" : "s"}`, "err");
      if (!isLive) {
        state.showLogs = true;
        state.logTab = "problems";
        renderLogs();
      }
      if (sc?.pdfExists && sc.pdfMtimeMs !== state.pdfMtimeMs) {
        await loadPdfDocument(true);
      }
    }
  } catch (e) {
    setStatus(`Error: ${e.message}`, "err");
  } finally {
    state.compiling = false;
    if (liveBtn) liveBtn.classList.remove("is-syncing");
    btn.disabled = false;
    btn.classList.remove("is-loading");
    $("compileLabel").textContent = "Compile";

    if (state.pendingFullCompile) {
      state.pendingFullCompile = false;
      state.pendingLiveCompile = false;
      setTimeout(() => compileNow({ live: false, fast: false }), 50);
    } else if (state.pendingLiveCompile && state.livePreview) {
      state.pendingLiveCompile = false;
      setTimeout(() => runLiveCompileIfReady(), 300);
    }
  }
}

async function cleanAuxNow() {
  if (!state.paperDir) {
    showToast("Open a LaTeX folder first");
    return;
  }
  try {
    const res = await app.callServerTool({
      name: "ls_clean_aux",
      arguments: { paperDir: state.paperDir, mainFile: state.mainFile },
    });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      showToast(
        sc.removedCount > 0
          ? `Cleaned ${sc.removedCount} auxiliary file${sc.removedCount === 1 ? "" : "s"}`
          : "Already clean"
      );
    } else {
      showToast(sc?.error || "Could not clean auxiliary files");
    }
  } catch (e) {
    showToast(e.message || "Clean failed");
  }
}

/* ==================== LIVE SYNC WITH AGENT EDITS ==================== */

let pollingBusy = false;
setInterval(async () => {
  if (
    pollingBusy ||
    state.compiling ||
    liveCompileTimer ||
    !state.paperDir ||
    !state.dirExists ||
    document.visibilityState !== "visible"
  ) {
    return;
  }
  pollingBusy = true;
  try {
    const res = await app.callServerTool({
      name: "ls_poll_status",
      arguments: {
        paperDir: state.paperDir,
        mainFile: state.mainFile,
        activeFile: state.activeFile,
      },
    });
    const sc = res?.structuredContent;
    if (!sc?.ok) return;

    if (Array.isArray(sc.files) && sc.files.join("\n") !== state.files.join("\n")) {
      state.files = sc.files;
      renderFilesAndTabs();
    }

    if (sc.fileMtimeMs && state.fileMtimeMs && sc.fileMtimeMs > state.fileMtimeMs + 50 && !isDirty()) {
      await loadState(state.paperDir, state.activeFile, false);
      showToast("Synced from disk");
    }

    if (sc.pdfExists && sc.pdfMtimeMs && sc.pdfMtimeMs > state.pdfMtimeMs + 50) {
      state.pdfExists = true;
      state.synctexExists = Boolean(sc.synctexExists);
      await loadPdfDocument(true);
      showToast("PDF refreshed");
    }
  } catch {
    // Ignore silent poll errors
  } finally {
    pollingBusy = false;
  }
}, POLL_INTERVAL_MS);

async function pickFolderDialog() {
  closeAllPopovers();
  setStatus("Picking folder…", "busy");
  try {
    const res = await app.callServerTool({
      name: "ls_pick_folder",
      arguments: { initialDir: state.paperDir || "" },
    });
    const sc = res?.structuredContent;
    if (sc?.ok && !sc.cancelled && sc.folder) {
      await loadState(sc.folder, sc.file || "", true);
      showToast(`Opened ${sc.folder.split(/[\\/]/).filter(Boolean).pop()}`);
    } else {
      setStatus(state.pdfExists ? "Ready" : state.paperDir ? "Not built" : "No folder", state.pdfExists ? "ok" : "idle");
    }
  } catch (err) {
    setStatus("Picker failed", "err");
    showToast(err.message || "Could not open folder picker");
  }
}

/* ==================== HOST CAPABILITY ACTIONS ==================== */

async function attachSelectionToChat() {
  if (!state.hostCaps.updateModelContext || !state.activeFile) return;
  const sel = editorView.state.selection.main;
  const doc = editorView.state.doc;
  let snippet = "";
  let label = state.activeFile;

  if (!sel.empty) {
    snippet = doc.sliceString(sel.from, sel.to);
    const startLn = doc.lineAt(sel.from).number;
    const endLn = doc.lineAt(sel.to).number;
    label = endLn > startLn ? `${state.activeFile} L${startLn}–${endLn}` : `${state.activeFile} L${startLn}`;
  } else {
    const from = Math.max(1, state.activeLine - 8);
    const to = Math.min(doc.lines, state.activeLine + 12);
    snippet = doc.sliceString(doc.line(from).from, doc.line(to).to);
    label = `${state.activeFile} L${from}–${to}`;
  }

  try {
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text: `From LaTeX Studio (${joinDisplayPath(state.paperDir, label)}):\n\`\`\`latex\n${snippet}\n\`\`\``,
          _meta: { "com.google.antigravity/ui": { label } },
        },
      ],
    });
    showToast(`Attached ${label} to chat`);
  } catch {
    showToast("Could not attach context");
  }
}

async function askAiToFixDiagnostics() {
  if (!state.hostCaps.message || !state.diagnostics.length) return;
  const summary = state.diagnostics
    .slice(0, 14)
    .map(
      (d) =>
        `- [${d.severity.toUpperCase()}] ${d.file || state.mainFile}${d.line ? `:${d.line}` : ""} — ${d.message}${d.detail ? ` (${d.detail})` : ""}`
    )
    .join("\n");

  const prompt = `Please fix these LaTeX compilation issues in \`${joinDisplayPath(state.paperDir, state.mainFile)}\`:\n\n${summary}`;
  try {
    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: prompt }],
    });
    showToast("Sent diagnostics to chat");
  } catch {
    showToast("Could not send message");
  }
}

/* ==================== EVENT WIRING ==================== */

function wireEvents() {
  window.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (mod && key === "s") {
      e.preventDefault();
      if (e.shiftKey) {
        compileNow({ live: false, fast: false });
      } else {
        clearLiveCompileTimer();
        saveActiveFile().then((ok) => {
          if (ok && state.livePreview) {
            runLiveCompileIfReady();
          } else if (ok && state.autoCompileOnSave) {
            compileNow({ live: false, fast: false });
          }
        });
      }
    } else if (mod && key === "f") {
      e.preventDefault();
      openFindBar();
    } else if (mod && key === "g") {
      e.preventDefault();
      openFindBar(":");
    } else if (mod && key === "/") {
      e.preventDefault();
      toggleLineComment();
    } else if (mod && key === "b") {
      e.preventDefault();
      state.sidebarOpen = !state.sidebarOpen;
      applySidebar();
    } else if (mod && key === "j") {
      e.preventDefault();
      if (e.shiftKey) {
        state.showLogs = !state.showLogs;
        renderLogs();
      } else {
        runForwardSync(state.activeLine, state.activeCol);
      }
    } else if (e.altKey && key === "z") {
      e.preventDefault();
      state.wordWrap = !state.wordWrap;
      applyWordWrap();
    } else if (e.key === "Escape") {
      hidePdfSelectionBar();
      hideCommentPopover();
      closeAllPopovers();
      if ($("newFileBox").classList.contains("open")) {
        $("newFileBox").classList.remove("open");
      } else if (state.findOpen) {
        closeFindBar();
      }
    }
  });

  $("btnSidebar").onclick = () => {
    state.sidebarOpen = !state.sidebarOpen;
    applySidebar();
  };
  $("tabSideFiles").onclick = () => {
    state.sidebarTab = "files";
    applySidebarTab();
  };
  $("tabSideOutline").onclick = () => {
    state.sidebarTab = "outline";
    applySidebarTab();
  };

  $("btnProject").onclick = (e) => {
    e.stopPropagation();
    const wasOpen = $("projectPopover").classList.contains("open");
    closeAllPopovers();
    if (!wasOpen) {
      renderRecentDirs();
      $("projectPopover").classList.add("open");
      $("btnProject").classList.add("open");
      $("btnProject").setAttribute("aria-expanded", "true");
      $("dirInput").focus();
      $("dirInput").select();
    }
  };
  $("projectPopover").onclick = (e) => e.stopPropagation();

  $("btnFileSwitch").onclick = (e) => {
    e.stopPropagation();
    const wasOpen = $("filePopover").classList.contains("open");
    closeAllPopovers();
    if (!wasOpen) {
      $("filePopover").classList.add("open");
      $("btnFileSwitch").classList.add("open");
      $("btnFileSwitch").setAttribute("aria-expanded", "true");
    }
  };
  $("filePopover").onclick = (e) => e.stopPropagation();
  $("quickNewFileInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const val = $("quickNewFileInput").value.trim();
      if (val) {
        closeAllPopovers();
        $("quickNewFileInput").value = "";
        createNewFile(val);
      }
    }
  });

  $("btnMore").onclick = (e) => {
    e.stopPropagation();
    const wasOpen = $("morePopover").classList.contains("open");
    closeAllPopovers();
    if (!wasOpen) {
      $("morePopover").classList.add("open");
      $("btnMore").setAttribute("aria-expanded", "true");
    }
  };
  $("morePopover").onclick = (e) => e.stopPropagation();

  $("menuSave").onclick = () => {
    closeAllPopovers();
    clearLiveCompileTimer();
    saveActiveFile().then((ok) => {
      if (ok && state.livePreview) runLiveCompileIfReady();
      else if (ok && state.autoCompileOnSave) compileNow({ live: false, fast: false });
    });
  };
  $("menuFind").onclick = () => { closeAllPopovers(); ensureCodeVisible(); openFindBar(); };
  $("menuGoto").onclick = () => { closeAllPopovers(); ensureCodeVisible(); openFindBar(":"); };
  $("menuSync").onclick = () => { closeAllPopovers(); runForwardSync(state.activeLine, state.activeCol); };
  $("menuEngine").onclick = () => {
    const idx = ENGINE_ORDER.indexOf(state.enginePref);
    state.enginePref = ENGINE_ORDER[(idx + 1) % ENGINE_ORDER.length];
    syncPrefsUI();
    scheduleSavePrefs();
    showToast(`Engine: ${ENGINE_LABELS[state.enginePref]}`);
  };
  const toggleLivePreview = () => {
    state.livePreview = !state.livePreview;
    if (!state.livePreview) {
      clearLiveCompileTimer();
      state.pendingLiveCompile = false;
      state.livePausedOnSyntax = false;
    }
    syncPrefsUI();
    scheduleSavePrefs();
    showToast(
      state.livePreview ? `Live preview on (${formatDelayLabel(state.liveDelayMs)})` : "Live preview off"
    );
    if (state.livePreview && isDirty()) scheduleLiveCompile(400);
  };
  $("btnLiveToggle").onclick = toggleLivePreview;
  $("menuLivePreview").onclick = () => {
    closeAllPopovers();
    toggleLivePreview();
  };
  $("menuLiveDelay").onclick = () => {
    const idx = LIVE_DELAY_OPTIONS.indexOf(state.liveDelayMs);
    state.liveDelayMs = LIVE_DELAY_OPTIONS[(idx + 1) % LIVE_DELAY_OPTIONS.length];
    syncPrefsUI();
    scheduleSavePrefs();
    showToast(`Live delay: ${formatDelayLabel(state.liveDelayMs)}`);
  };
  $("menuWrap").onclick = () => {
    closeAllPopovers();
    state.wordWrap = !state.wordWrap;
    applyWordWrap();
    scheduleSavePrefs();
  };
  $("menuMathPreview").onclick = () => {
    closeAllPopovers();
    state.mathPreviewEnabled = !state.mathPreviewEnabled;
    syncPrefsUI();
    editorView.dispatch({ effects: toggleMathPreviewEffect.of(state.mathPreviewEnabled) });
    scheduleSavePrefs();
    showToast(state.mathPreviewEnabled ? "Formula preview enabled" : "Formula preview hidden");
  };
  $("menuChktex").onclick = () => {
    closeAllPopovers();
    compileNow({ runChktex: true });
  };
  $("menuCleanAux").onclick = () => {
    closeAllPopovers();
    cleanAuxNow();
  };
  $("menuRefresh").onclick = async () => {
    closeAllPopovers();
    if (!state.paperDir) return;
    if (isDirty()) {
      const now = Date.now();
      if (now > state.reloadConfirmUntil) {
        state.reloadConfirmUntil = now + 5000;
        showToast("Unsaved changes — click Reload again to discard");
        return;
      }
      state.reloadConfirmUntil = 0;
    }
    await loadState(state.paperDir, state.activeFile, true);
    showToast("Reloaded from disk");
  };
  $("menuLogs").onclick = () => {
    closeAllPopovers();
    state.showLogs = !state.showLogs;
    renderLogs();
  };
  $("menuReleases").onclick = async () => {
    closeAllPopovers();
    const url = "https://github.com/Anthony-Li-Anran/antigravity-latex-studio/releases";
    if (state.hostCaps.openLinks) {
      try {
        await app.openLink({ url });
        return;
      } catch {
        // fall back to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast("Copied Releases URL");
    } catch {
      showToast(url);
    }
  };

  window.addEventListener("click", closeAllPopovers);

  $("btnBrowseDir").onclick = () => pickFolderDialog();
  $("btnLoadDir").onclick = () => {
    const d = $("dirInput").value.trim();
    if (d) {
      closeAllPopovers();
      loadState(d, "", true);
    }
  };
  $("dirInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("btnLoadDir").click();
  });

  $("btnCompile").onclick = () => compileNow();
  $("statusBadge").onclick = () => {
    state.showLogs = !state.showLogs;
    renderLogs();
  };
  $("btnCloseLogs").onclick = () => {
    state.showLogs = false;
    renderLogs();
  };

  $("btnToggleCode").onclick = () => {
    if (state.showCode && !state.showPdf) {
      state.showPdf = true;
    } else {
      state.showCode = !state.showCode;
    }
    applyLayout();
    if (state.showPdf && state.zoomMode === "fit") applyZoomRelayout();
  };
  $("btnTogglePdf").onclick = () => {
    if (state.showPdf && !state.showCode) {
      state.showCode = true;
    } else {
      state.showPdf = !state.showPdf;
    }
    applyLayout();
    if (state.showPdf && state.zoomMode === "fit") applyZoomRelayout();
  };

  $("btnNewFile").onclick = () => {
    const box = $("newFileBox");
    const open = !box.classList.contains("open");
    box.classList.toggle("open", open);
    if (open) $("newFileInput").focus();
  };
  $("newFileInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") createNewFile($("newFileInput").value);
    else if (e.key === "Escape") $("newFileBox").classList.remove("open");
  });

  $("btnSyncPdf").onclick = () => runForwardSync(state.activeLine, state.activeCol);
  $("btnAttachCtx").onclick = () => attachSelectionToChat();
  $("btnFind").onclick = () => (state.findOpen ? closeFindBar() : openFindBar());
  $("cursorPos").onclick = () => openFindBar(":");

  $("searchInput").addEventListener("input", () => {
    state.findQuery = $("searchInput").value;
    updateFindStats();
  });
  $("searchInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const raw = $("searchInput").value.trim();
      if (raw.startsWith(":")) {
        const ln = Number(raw.slice(1).trim());
        if (Number.isFinite(ln) && ln > 0) {
          closeFindBar();
          jumpToLine(ln, true);
        }
        return;
      }
      if (e.shiftKey) findPrevious(editorView);
      else findNext(editorView);
      updateFindStats();
    }
  });
  $("btnFindNext").onclick = () => {
    findNext(editorView);
    updateFindStats();
  };
  $("btnFindPrev").onclick = () => {
    findPrevious(editorView);
    updateFindStats();
  };
  $("btnFindClose").onclick = () => closeFindBar();

  // PDF controls
  $("btnPrevPage").onclick = () => scrollToPdfPage(state.currentPage - 1);
  $("btnNextPage").onclick = () => scrollToPdfPage(state.currentPage + 1);
  $("pageJumpInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      scrollToPdfPage($("pageJumpInput").value);
      $("pageJumpInput").blur();
    }
  });
  $("btnZoomOut").onclick = () => {
    state.zoomMode = "manual";
    state.manualScale = Math.max(0.45, state.currentScale - 0.15);
    applyZoomRelayout();
  };
  $("btnZoomIn").onclick = () => {
    state.zoomMode = "manual";
    state.manualScale = Math.min(3.0, state.currentScale + 0.15);
    applyZoomRelayout();
  };
  $("btnZoomFit").onclick = () => {
    if (state.zoomMode === "fit") {
      state.zoomMode = "manual";
      state.manualScale = 1.0;
    } else {
      state.zoomMode = "fit";
    }
    applyZoomRelayout();
  };
  $("btnPaperDim").onclick = () => {
    state.paperDim = !state.paperDim;
    syncPrefsUI();
    scheduleSavePrefs();
  };

  $("pdfPages").addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      state.zoomMode = "manual";
      state.manualScale = Math.max(0.45, Math.min(3.0, state.currentScale + (e.deltaY < 0 ? 0.12 : -0.12)));
      applyZoomRelayout();
    },
    { passive: false }
  );
  $("pdfPages").addEventListener("mouseup", () => setTimeout(handlePdfSelectionChange, 20));
  $("pdfPages").addEventListener("scroll", hidePdfSelectionBar);

  $("btnPdfQuote").onclick = () => quotePdfSelection();
  $("btnPdfComment").onclick = () => openCommentPopover();
  $("btnPdfCommentCancel").onclick = () => hideCommentPopover();
  $("btnPdfCommentSend").onclick = () => submitPdfComment();
  $("pdfCommentInput").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      submitPdfComment();
    }
  });

  // Diagnostics drawer
  document.querySelectorAll(".log-tab").forEach((tab) => {
    tab.onclick = () => {
      state.logTab = tab.dataset.logtab;
      renderLogs();
    };
  });
  $("btnAskFix").onclick = () => askAiToFixDiagnostics();
  $("btnCopyLog").onclick = async () => {
    const text =
      state.logTab === "problems"
        ? state.diagnostics
            .map((d) => `[${d.severity}] ${d.file || ""}${d.line ? `:${d.line}` : ""} ${d.message}`)
            .join("\n")
        : state.logTail;
    try {
      await navigator.clipboard.writeText(text || "");
      showToast("Copied to clipboard");
    } catch {
      showToast("Copy unavailable");
    }
  };

  // Hairline draggable split divider (double-click resets 50/50, arrow keys resize)
  const divider = $("splitDivider");
  divider.addEventListener("dblclick", () => {
    state.splitRatio = 0.5;
    applyLayout();
    scheduleSavePrefs();
    if (state.zoomMode === "fit") applyZoomRelayout();
  });
  divider.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      state.splitRatio = Math.max(0.24, state.splitRatio - 0.04);
      applyLayout();
      scheduleSavePrefs();
      if (state.zoomMode === "fit") applyZoomRelayout();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      state.splitRatio = Math.min(0.76, state.splitRatio + 0.04);
      applyLayout();
      scheduleSavePrefs();
      if (state.zoomMode === "fit") applyZoomRelayout();
    } else if (e.key === "Home") {
      e.preventDefault();
      state.splitRatio = 0.5;
      applyLayout();
      scheduleSavePrefs();
      if (state.zoomMode === "fit") applyZoomRelayout();
    }
  });
  let dragging = false;
  divider.addEventListener("mousedown", (e) => {
    dragging = true;
    divider.classList.add("dragging");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  });
  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const ws = $("workspace").getBoundingClientRect();
    state.splitRatio = Math.max(0.24, Math.min(0.76, (e.clientX - ws.left) / ws.width));
    applyLayout();
  });
  window.addEventListener("mouseup", () => {
    if (dragging) {
      dragging = false;
      divider.classList.remove("dragging");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      scheduleSavePrefs();
      if (state.zoomMode === "fit") applyZoomRelayout();
    }
  });

  window.addEventListener("resize", () => {
    if (state.zoomMode === "fit" && state.showPdf) {
      applyZoomRelayout();
    }
  });
}

/* ==================== MCP APP LIFECYCLE ==================== */

function applyHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

app.ontoolinput = () => setStatus("Opening…", "busy");
app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyProjectState(result.structuredContent, true);
  }
};
app.onhostcontextchanged = (ctx) => applyHostContext(ctx);

wireEvents();
applyPlatformShortcuts();
applySidebar();
applySidebarTab();
applyWordWrap();
applyLayout();
updateZoomLabel();

await app.connect();
applyHostContext(app.getHostContext());

const caps = app.getHostCapabilities() || {};
state.hostCaps.message = Boolean(caps.message);
state.hostCaps.updateModelContext = Boolean(caps.updateModelContext);
state.hostCaps.openLinks = Boolean(caps.openLinks);
$("btnAttachCtx").classList.toggle("supported", state.hostCaps.updateModelContext);
renderLogs();

if (!state.paperDir) {
  await loadState("", "", false);
}
