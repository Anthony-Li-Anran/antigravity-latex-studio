import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  cleanAuxFiles,
  collectProjectSymbols,
  detectMainFile,
  detectTexEngine,
  extractOutline,
  listProjectFiles,
  parseChktexOutput,
  parseDiagnostics,
  resolvePaperTarget,
  safeFilePath,
  toRelPosix,
} from "./lib/core.mjs";
import { resolveSynctexPath, synctexForward, synctexReverse } from "./lib/synctex.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://latex-studio/app.html";
const CHUNK_BYTES = 384 * 1024;
const SERVER_VERSION = "3.5.0";

const RERUN_RE =
  /Rerun to get|Label\(s\) may have changed|Citation .* undefined|There were undefined references|Table widths have changed|Please \(re\)run/i;

const DEFAULT_PREFS = {
  wordWrap: true,
  mathPreviewEnabled: true,
  paperDim: false,
  splitRatio: 0.48,
  enginePref: "auto", // auto | pdflatex | xelatex | lualatex
  autoCompileOnSave: false,
  livePreview: true,
  liveDelayMs: 1200,
};

const VALID_ENGINES = new Set(["auto", "pdflatex", "xelatex", "lualatex"]);
const compileLocks = new Map();

function getTexSearchDirs() {
  const seen = new Set();
  const dirs = [];
  const add = (p) => {
    if (!p) return;
    const norm = path.resolve(p);
    const key = process.platform === "win32" ? norm.toLowerCase() : norm;
    if (seen.has(key)) return;
    try {
      if (fs.existsSync(norm) && fs.statSync(norm).isDirectory()) {
        seen.add(key);
        dirs.push(norm);
      }
    } catch {}
  };

  if (process.env.LATEX_STUDIO_TEX_BIN) {
    for (const d of process.env.LATEX_STUDIO_TEX_BIN.split(path.delimiter)) add(d.trim());
  }
  if (process.env.PATH) {
    for (const d of process.env.PATH.split(path.delimiter)) add(d.trim());
  }

  if (process.platform === "darwin") {
    for (const d of [
      "/Library/TeX/texbin",
      "/usr/local/texlive/2026/bin/universal-darwin",
      "/usr/local/texlive/2025/bin/universal-darwin",
      "/usr/local/texlive/2024/bin/universal-darwin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      path.join(os.homedir(), "Library/TinyTeX/bin/universal-darwin"),
    ]) {
      add(d);
    }
  } else if (process.platform === "win32") {
    for (const d of [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs/MiKTeX/miktex/bin/x64") : "",
      "C:\\Program Files\\MiKTeX\\miktex\\bin\\x64",
      "C:\\texlive\\2026\\bin\\windows",
      "C:\\texlive\\2025\\bin\\windows",
      "C:\\texlive\\2024\\bin\\windows",
      process.env.APPDATA ? path.join(process.env.APPDATA, "TinyTeX/bin/windows") : "",
    ]) {
      add(d);
    }
  } else {
    for (const d of [
      "/usr/local/texlive/2026/bin/x86_64-linux",
      "/usr/local/texlive/2025/bin/x86_64-linux",
      "/usr/local/texlive/2024/bin/x86_64-linux",
      "/usr/local/bin",
      "/usr/bin",
      path.join(os.homedir(), ".TinyTeX/bin/x86_64-linux"),
    ]) {
      add(d);
    }
  }
  return dirs;
}

function getTexEnv() {
  const dirs = getTexSearchDirs();
  return dirs.length ? { ...process.env, PATH: dirs.join(path.delimiter) } : { ...process.env };
}

function resolveDataDir() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--data-dir=")) {
      const val = arg.slice("--data-dir=".length).trim();
      if (val && !val.includes("${PLUGIN_DATA}")) {
        return path.resolve(val);
      }
    }
  }
  return path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "latex-studio");
}

const DATA_DIR = resolveDataDir();
const STATE_FILE = path.join(DATA_DIR, "state.json");

function sanitizePrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const split = Number(src.splitRatio);
  const liveDelay = Number(src.liveDelayMs);
  const enginePref = VALID_ENGINES.has(String(src.enginePref || "")) ? String(src.enginePref) : DEFAULT_PREFS.enginePref;
  return {
    wordWrap: typeof src.wordWrap === "boolean" ? src.wordWrap : DEFAULT_PREFS.wordWrap,
    mathPreviewEnabled:
      typeof src.mathPreviewEnabled === "boolean" ? src.mathPreviewEnabled : DEFAULT_PREFS.mathPreviewEnabled,
    paperDim: typeof src.paperDim === "boolean" ? src.paperDim : DEFAULT_PREFS.paperDim,
    splitRatio: Number.isFinite(split) ? Math.max(0.24, Math.min(0.76, split)) : DEFAULT_PREFS.splitRatio,
    enginePref,
    autoCompileOnSave:
      typeof src.autoCompileOnSave === "boolean" ? src.autoCompileOnSave : DEFAULT_PREFS.autoCompileOnSave,
    livePreview: typeof src.livePreview === "boolean" ? src.livePreview : DEFAULT_PREFS.livePreview,
    liveDelayMs: Number.isFinite(liveDelay)
      ? Math.max(500, Math.min(5000, Math.round(liveDelay)))
      : DEFAULT_PREFS.liveDelayMs,
  };
}

function sanitizeRecentDirs(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) continue;
    const abs = path.resolve(item.trim());
    const key = process.platform === "win32" ? abs.toLowerCase() : abs;
    if (seen.has(key)) continue;
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
        seen.add(key);
        out.push(abs);
      }
    } catch {}
    if (out.length >= 6) break;
  }
  return out;
}

function loadPersistedState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf-8")) || {};
      return {
        lastPaperDir: typeof parsed.lastPaperDir === "string" ? parsed.lastPaperDir : "",
        recentDirs: sanitizeRecentDirs(parsed.recentDirs),
        prefs: sanitizePrefs(parsed.prefs),
      };
    }
  } catch {}
  return { lastPaperDir: "", recentDirs: [], prefs: { ...DEFAULT_PREFS } };
}

function savePersistedState(patch) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const prev = loadPersistedState();
    const next = {
      lastPaperDir: patch.lastPaperDir !== undefined ? String(patch.lastPaperDir || "") : prev.lastPaperDir,
      recentDirs: patch.recentDirs !== undefined ? sanitizeRecentDirs(patch.recentDirs) : prev.recentDirs,
      prefs: patch.prefs !== undefined ? sanitizePrefs({ ...prev.prefs, ...patch.prefs }) : prev.prefs,
    };
    const tmpFile = path.join(DATA_DIR, `state.json.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2), "utf-8");
    fs.renameSync(tmpFile, STATE_FILE);
    return next;
  } catch {
    return loadPersistedState();
  }
}

function recordRecentDir(dir) {
  const abs = path.resolve(dir);
  const prev = loadPersistedState();
  const nextRecent = [abs, ...prev.recentDirs].slice(0, 12);
  return savePersistedState({ lastPaperDir: abs, recentDirs: nextRecent });
}

function resolveBinary(exe) {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of getTexSearchDirs()) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${exe}${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {}
    }
  }
  return null;
}

function binPath(exe) {
  return resolveBinary(exe) || exe;
}

function resolvePaperDirAndFile(inputPath, activeFile = "") {
  const target = resolvePaperTarget(inputPath, activeFile);
  if (target.paperDir) return target;
  const envDir = process.env.LATEX_STUDIO_DIR && process.env.LATEX_STUDIO_DIR.trim();
  if (envDir) return resolvePaperTarget(envDir, target.activeFile);
  const saved = loadPersistedState();
  if (saved.lastPaperDir && fs.existsSync(saved.lastPaperDir)) {
    return { paperDir: path.resolve(saved.lastPaperDir), activeFile: target.activeFile };
  }
  return { paperDir: "", activeFile: "" };
}

function resolvePaperDir(inputDir) {
  return resolvePaperDirAndFile(inputDir).paperDir;
}

function getFileStat(p) {
  try {
    const st = fs.statSync(p);
    return { exists: true, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return { exists: false, mtimeMs: 0, size: 0 };
  }
}

async function runChktexLint(paperDir, mainFile) {
  const chktexBin = resolveBinary("chktex");
  if (!chktexBin) return [];
  try {
    const { stdout } = await execFileAsync(
      chktexBin,
      ["-q", "-v0", "-f%f:%l:%m\n", mainFile],
      { cwd: paperDir, env: getTexEnv(), timeout: 15000, maxBuffer: 4 * 1024 * 1024 }
    );
    return parseChktexOutput(stdout, paperDir, mainFile);
  } catch (err) {
    return parseChktexOutput(err.stdout || "", paperDir, mainFile);
  }
}

function getPdfPathForMain(paperDir, mainFile) {
  const mainBase = path.basename(mainFile).replace(/\.tex$/i, "");
  const mainDirRel = path.dirname(mainFile);
  const buildDir = mainDirRel && mainDirRel !== "." ? path.join(paperDir, mainDirRel) : paperDir;
  return path.join(buildDir, `${mainBase}.pdf`);
}

async function runCompile(paperDir, requestedMain = "main.tex", opts = {}) {
  const lockKey = process.platform === "win32" ? path.resolve(paperDir).toLowerCase() : path.resolve(paperDir);
  if (compileLocks.get(lockKey)) {
    const existingMain = requestedMain || "main.tex";
    const pdfStat = getFileStat(getPdfPathForMain(paperDir, existingMain));
    return {
      success: false,
      busy: true,
      pdfExists: pdfStat.exists,
      pdfMtimeMs: pdfStat.mtimeMs,
      pdfSizeBytes: pdfStat.size,
      synctexExists: pdfStat.exists && Boolean(resolveSynctexPath(getPdfPathForMain(paperDir, existingMain))),
      engine: opts.engine && opts.engine !== "auto" ? opts.engine : "pdflatex",
      bibTool: null,
      passes: 0,
      mainFile: existingMain,
      errorCount: 1,
      warningCount: 0,
      diagnostics: [
        {
          severity: "warning",
          file: existingMain,
          line: null,
          message: "Another compile is already running for this project. Please wait for it to finish.",
        },
      ],
      logTail: "Compile skipped: a build is already in progress for this folder.",
      durationMs: 0,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    };
  }

  compileLocks.set(lockKey, true);
  try {
    const startedAt = Date.now();
    const files = listProjectFiles(paperDir);
    const mainFile = detectMainFile(paperDir, files, requestedMain) || requestedMain || "main.tex";
    const mainBase = path.basename(mainFile).replace(/\.tex$/i, "");
    const mainDirRel = path.dirname(mainFile);
    const buildDir = mainDirRel && mainDirRel !== "." ? path.join(paperDir, mainDirRel) : paperDir;
    const mainFileName = path.basename(mainFile);
    const requestedEngine = opts.engine && opts.engine !== "auto" ? String(opts.engine).toLowerCase() : "";
    const engine =
      requestedEngine && VALID_ENGINES.has(requestedEngine) && requestedEngine !== "auto"
        ? requestedEngine
        : detectTexEngine(paperDir, mainFile);

    const engineBin = resolveBinary(engine);
    if (!engineBin) {
      const pdfPath = path.join(buildDir, `${mainBase}.pdf`);
      const pdfStat = getFileStat(pdfPath);
      const helpMsg =
        `TeX engine '${engine}' was not found on PATH. Install TeX Live, MacTeX, MiKTeX, or TinyTeX — or set LATEX_STUDIO_TEX_BIN to your TeX bin directory — then run latex_doctor to verify.`;
      return {
        success: false,
        pdfExists: pdfStat.exists,
        pdfMtimeMs: pdfStat.mtimeMs,
        pdfSizeBytes: pdfStat.size,
        synctexExists: pdfStat.exists && Boolean(resolveSynctexPath(pdfPath)),
        engine,
        bibTool: null,
        passes: 0,
        mainFile,
        errorCount: 1,
        warningCount: 0,
        diagnostics: [{ severity: "error", file: mainFile, line: null, message: helpMsg }],
        logTail: helpMsg,
        durationMs: Date.now() - startedAt,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      };
    }

    const engineArgs = ["-synctex=1", "-interaction=nonstopmode", "-file-line-error", mainFileName];

    const runStep = async (cmd, args) => {
      try {
        const { stdout, stderr } = await execFileAsync(binPath(cmd), args, {
          cwd: buildDir,
          env: getTexEnv(),
          timeout: 120000,
          maxBuffer: 25 * 1024 * 1024,
        });
        return { ok: true, out: `${stdout || ""}\n${stderr || ""}` };
      } catch (err) {
        return { ok: false, out: `${err.stdout || ""}\n${err.stderr || ""}\n${err.message || ""}` };
      }
    };

    let passes = 0;
    let bibTool = null;
    let bibOut = "";

    // Pass 1
    const s1 = await runStep(engine, engineArgs);
    passes = 1;
    let finalLog = s1.out || "";
    let diagnostics = parseDiagnostics(finalLog, paperDir, mainFile, "");
    const p1Errors = diagnostics.filter((d) => d.severity === "error").length;
    const p1Fatal = !s1.ok && (p1Errors > 0 || finalLog.split(/\r?\n/).some((l) => l.startsWith("! ")));

    const isFast = Boolean(opts.fast);

    // Only run bibliography & extra passes when full build and Pass 1 didn't hit a fatal error
    if (!isFast && !p1Fatal) {
      const bcfPath = path.join(buildDir, `${mainBase}.bcf`);
      const auxPath = path.join(buildDir, `${mainBase}.aux`);
      const hasBibFile = files.some((f) => f.endsWith(".bib"));
      let ranBib = false;

      if (fs.existsSync(bcfPath) && resolveBinary("biber")) {
        const sb = await runStep("biber", [mainBase]);
        bibTool = "biber";
        bibOut = sb.out;
        ranBib = true;
      } else if (hasBibFile && fs.existsSync(auxPath) && resolveBinary("bibtex")) {
        let auxHasBib = false;
        try {
          auxHasBib = /\\bibdata\{/.test(fs.readFileSync(auxPath, "utf-8"));
        } catch {}
        if (auxHasBib) {
          const sb = await runStep("bibtex", [mainBase]);
          bibTool = "bibtex";
          bibOut = sb.out;
          ranBib = true;
        }
      }

      const needPass2 = ranBib || RERUN_RE.test(finalLog);
      if (needPass2) {
        const s2 = await runStep(engine, engineArgs);
        passes = 2;
        finalLog = s2.out || finalLog;
        diagnostics = parseDiagnostics(finalLog, paperDir, mainFile, bibOut);
        const p2Errors = diagnostics.filter((d) => d.severity === "error").length;
        const p2Fatal = !s2.ok && (p2Errors > 0 || finalLog.split(/\r?\n/).some((l) => l.startsWith("! ")));

        const needPass3 = !p2Fatal && (ranBib || RERUN_RE.test(finalLog));
        if (needPass3) {
          const s3 = await runStep(engine, engineArgs);
          passes = 3;
          finalLog = s3.out || finalLog;
          diagnostics = parseDiagnostics(finalLog, paperDir, mainFile, bibOut);
        }
      } else {
        diagnostics = parseDiagnostics(finalLog, paperDir, mainFile, bibOut);
      }
    }

    if (opts.runChktex) {
      const lintItems = await runChktexLint(paperDir, mainFile);
      diagnostics = [...diagnostics, ...lintItems].slice(0, 100);
    }

    const pdfPath = path.join(buildDir, `${mainBase}.pdf`);
    const pdfStat = getFileStat(pdfPath);
    const synctexExists = Boolean(resolveSynctexPath(pdfPath));
    const errorCount = diagnostics.filter((d) => d.severity === "error").length;
    const warningCount = diagnostics.filter((d) => d.severity === "warning").length;
    const hasFatal = errorCount > 0 || finalLog.split(/\r?\n/).some((l) => l.startsWith("! "));

    const logLines = finalLog.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const passDesc = isFast ? "fast pass" : `${passes} pass${passes > 1 ? "es" : ""}${bibTool ? ` + ${bibTool}` : ""}`;
    const logTail = [
      `--- ${engine} (${passDesc}) ---`,
      bibOut ? `\n[${bibTool}]\n${bibOut.trim().split(/\r?\n/).slice(-14).join("\n")}\n` : "",
      logLines.slice(-75).join("\n"),
    ]
      .filter(Boolean)
      .join("\n");

    return {
      success: pdfStat.exists && !hasFatal,
      fast: isFast,
      pdfExists: pdfStat.exists,
      pdfMtimeMs: pdfStat.mtimeMs,
      pdfSizeBytes: pdfStat.size,
      synctexExists,
      engine,
      bibTool,
      passes,
      mainFile,
      errorCount,
      warningCount,
      diagnostics,
      logTail,
      durationMs: Date.now() - startedAt,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    };
  } finally {
    compileLocks.delete(lockKey);
  }
}

function findPythonBinary() {
  const fromPath = resolveBinary("python") || resolveBinary("python3");
  if (fromPath) return fromPath;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const pyRoot = path.join(process.env.LOCALAPPDATA, "Programs", "Python");
    if (fs.existsSync(pyRoot)) {
      try {
        const dirs = fs
          .readdirSync(pyRoot)
          .filter((d) => /^Python3\d+$/i.test(d))
          .sort()
          .reverse();
        for (const d of dirs) {
          const cand = path.join(pyRoot, d, "python.exe");
          if (fs.existsSync(cand)) return cand;
        }
      } catch {}
    }
  }
  return null;
}

async function pickFolderWithPython(pyBin, safeInit) {
  const pyScript = [
    "import json, os, sys, tkinter as tk",
    "from tkinter import filedialog",
    "if sys.platform == 'win32':",
    "    try:",
    "        import ctypes",
    "        ctypes.windll.shcore.SetProcessDpiAwareness(1)",
    "    except Exception: pass",
    "root = tk.Tk()",
    "root.withdraw()",
    "root.lift()",
    "root.attributes('-topmost', True)",
    "root.update()",
    "init = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else None",
    "folder = filedialog.askdirectory(parent=root, title='Select LaTeX paper folder', initialdir=init, mustexist=True)",
    "try: root.destroy()",
    "except Exception: pass",
    "if folder:",
    "    sys.stdout.buffer.write(json.dumps({'folder': os.path.normpath(folder), 'file': ''}).encode('utf-8'))",
  ].join("\n");

  const { stdout } = await execFileAsync(pyBin, ["-c", pyScript, safeInit], {
    timeout: 180000,
    maxBuffer: 1024 * 1024,
  });
  const raw = String(stdout || "").trim();
  if (!raw) return { folder: "", file: "" };
  const parsed = JSON.parse(raw);
  return { folder: String(parsed.folder || "").trim(), file: "" };
}

async function pickFolderNative(initialDir = "") {
  const safeInit = initialDir && fs.existsSync(initialDir) ? path.resolve(initialDir) : "";

  // macOS: Native Finder folder picker via osascript
  if (process.platform === "darwin") {
    const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const script = safeInit
      ? `POSIX path of (choose folder with prompt "Select LaTeX paper folder" default location (POSIX file "${esc(safeInit)}"))`
      : `POSIX path of (choose folder with prompt "Select LaTeX paper folder")`;
    try {
      const { stdout } = await execFileAsync("osascript", ["-e", script], {
        timeout: 180000,
        maxBuffer: 1024 * 1024,
      });
      let folder = String(stdout || "").trim();
      if (folder.length > 1 && folder.endsWith("/")) folder = folder.slice(0, -1);
      return { folder, file: "" };
    } catch (err) {
      const msg = String(err.stderr || err.message || "");
      if (msg.includes("-128") || /cancel/i.test(msg)) {
        return { folder: "", file: "" };
      }
      throw new Error(`macOS folder picker failed: ${msg}`);
    }
  }

  // Linux: zenity -> kdialog -> Python Tk
  if (process.platform === "linux") {
    const zenity = resolveBinary("zenity");
    if (zenity) {
      try {
        const args = ["--file-selection", "--directory", "--title=Select LaTeX paper folder"];
        if (safeInit) args.push(`--filename=${safeInit}/`);
        const { stdout } = await execFileAsync(zenity, args, { timeout: 180000, maxBuffer: 1024 * 1024 });
        return { folder: String(stdout || "").trim(), file: "" };
      } catch (err) {
        if (err.code === 1) return { folder: "", file: "" };
      }
    }
    const kdialog = resolveBinary("kdialog");
    if (kdialog) {
      try {
        const args = ["--getexistingdirectory", safeInit || os.homedir(), "--title", "Select LaTeX paper folder"];
        const { stdout } = await execFileAsync(kdialog, args, { timeout: 180000, maxBuffer: 1024 * 1024 });
        return { folder: String(stdout || "").trim(), file: "" };
      } catch (err) {
        if (err.code === 1) return { folder: "", file: "" };
      }
    }
    const pyBin = findPythonBinary();
    if (pyBin) {
      return await pickFolderWithPython(pyBin, safeInit);
    }
    throw new Error("No folder dialog utility found. Install zenity, kdialog, or python3-tk.");
  }

  // Windows: Python Tk invokes native Explorer IFileOpenDialog (FOS_PICKFOLDERS)
  if (process.platform === "win32") {
    const pyBin = findPythonBinary();
    if (pyBin) {
      try {
        return await pickFolderWithPython(pyBin, safeInit);
      } catch {
        // fall through to WPF OpenFileDialog
      }
    }

    const escInit = safeInit.replace(/'/g, "''");
    const psScript = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName PresentationFramework",
      "$dlg = New-Object Microsoft.Win32.OpenFileDialog",
      "$dlg.Title = 'Select a .tex file inside your LaTeX paper folder'",
      "$dlg.Filter = 'LaTeX files (*.tex)|*.tex|All files (*.*)|*.*'",
      "$dlg.ValidateNames = $true",
      "$dlg.CheckFileExists = $true",
      escInit ? `$dlg.InitialDirectory = '${escInit}'` : "",
      "if ($dlg.ShowDialog() -eq $true -and $dlg.FileName) {",
      "  $p = $dlg.FileName",
      "  $obj = @{ folder = (Split-Path -LiteralPath $p -Parent); file = (Split-Path -LiteralPath $p -Leaf) }",
      "  [Console]::Out.Write(($obj | ConvertTo-Json -Compress))",
      "}",
    ]
      .filter(Boolean)
      .join("; ");

    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-Command", psScript],
      { timeout: 180000, maxBuffer: 1024 * 1024 }
    );
    const raw = String(stdout || "").trim();
    if (!raw) return { folder: "", file: "" };
    try {
      const parsed = JSON.parse(raw);
      return { folder: String(parsed.folder || "").trim(), file: String(parsed.file || "").trim() };
    } catch {
      return { folder: "", file: "" };
    }
  }

  throw new Error(`Unsupported platform: ${process.platform}`);
}

async function buildState(paperDirInput, activeFileInput) {
  const { paperDir: dir, activeFile } = resolvePaperDirAndFile(paperDirInput, activeFileInput);
  let persisted = loadPersistedState();

  if (!dir) {
    return {
      paperDir: "",
      projectName: "LaTeX Studio",
      dirExists: false,
      files: [],
      mainFile: "main.tex",
      activeFile: "",
      content: "",
      outline: [],
      bibKeys: [],
      labels: [],
      macros: {},
      recentDirs: persisted.recentDirs,
      prefs: persisted.prefs,
      fileMtimeMs: 0,
      pdfExists: false,
      pdfMtimeMs: 0,
      pdfSizeBytes: 0,
      synctexExists: false,
    };
  }

  const exists = fs.existsSync(dir);
  if (exists) {
    persisted = recordRecentDir(dir);
  }
  const files = exists ? listProjectFiles(dir) : [];
  const mainFile = exists ? detectMainFile(dir, files, activeFile) : "main.tex";
  const chosen = activeFile && files.includes(activeFile) ? activeFile : files[0] || mainFile;

  let content = "";
  let fileMtimeMs = 0;
  if (exists && chosen) {
    try {
      const full = safeFilePath(dir, chosen);
      if (fs.existsSync(full)) {
        content = fs.readFileSync(full, "utf-8");
        fileMtimeMs = fs.statSync(full).mtimeMs;
      }
    } catch {}
  }

  const pdfPath = getPdfPathForMain(dir, mainFile);
  const pdfStat = exists ? getFileStat(pdfPath) : { exists: false, mtimeMs: 0, size: 0 };
  const synctexExists = pdfStat.exists && Boolean(resolveSynctexPath(pdfPath));
  const { bibKeys, labels, macros } = exists
    ? collectProjectSymbols(dir, files)
    : { bibKeys: [], labels: [], macros: {} };

  return {
    paperDir: dir,
    projectName: path.basename(dir) || dir,
    dirExists: exists,
    files,
    mainFile,
    activeFile: chosen,
    content,
    outline: chosen.endsWith(".tex") ? extractOutline(content) : [],
    bibKeys,
    labels,
    macros,
    recentDirs: persisted.recentDirs,
    prefs: persisted.prefs,
    fileMtimeMs,
    pdfExists: pdfStat.exists,
    pdfMtimeMs: pdfStat.mtimeMs,
    pdfSizeBytes: pdfStat.size,
    synctexExists,
  };
}

const server = new Server(
  { name: "latex-studio", version: SERVER_VERSION },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: "LaTeX Studio",
      description: "Split-pane LaTeX studio with CodeMirror 6, vector PDF.js preview, and bidirectional SyncTeX",
      mimeType: "text/html;profile=mcp-app",
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) {
    throw new Error(`Unknown resource: ${req.params.uri}`);
  }
  const htmlPath = fs.existsSync(path.join(__dirname, "app.html"))
    ? path.join(__dirname, "app.html")
    : path.join(__dirname, "dist", "app.html");
  const html = fs.readFileSync(htmlPath, "utf-8");
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "open_latex_studio",
      description:
        "Open LaTeX Studio in the side pane to edit multi-file LaTeX sources alongside live vector PDF.js preview with bidirectional SyncTeX.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: {
            type: "string",
            description: "Optional path to the LaTeX paper directory or a .tex file inside it.",
          },
          activeFile: {
            type: "string",
            description: "Optional relative file path to open initially (defaults to main.tex).",
          },
        },
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "LaTeX Studio", hideFloatingComposer: true },
            { type: "global", title: "LaTeX Studio" },
          ],
        },
      },
    },
    {
      name: "latex_compile",
      description:
        "Compile a LaTeX paper using local TeX Live / MacTeX / MiKTeX / TinyTeX (smart multi-pass pdflatex/xelatex/lualatex + biber/bibtex + SyncTeX) and return structured diagnostics.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: {
            type: "string",
            description: "Path to the LaTeX paper directory or main .tex file (defaults to last opened directory).",
          },
          mainFile: {
            type: "string",
            description: "Optional main .tex file relative to paperDir.",
          },
          engine: {
            type: "string",
            enum: ["auto", "pdflatex", "xelatex", "lualatex"],
            description: "Optional TeX engine override (defaults to auto-detection).",
          },
          runChktex: {
            type: "boolean",
            description: "Optional: also run chktex static lint warnings.",
          },
          fast: {
            type: "boolean",
            description: "Optional: run a single fast TeX pass for live preview (skips bibtex/biber and extra passes).",
          },
        },
      },
    },
    {
      name: "latex_doctor",
      description:
        "Inspect local TeX toolchain availability (pdflatex, xelatex, lualatex, bibtex, biber, synctex, chktex, latexmk) and plugin data directory.",
      inputSchema: {
        type: "object",
        properties: {},
      },
    },
    {
      name: "ls_get_state",
      description: "Read project files list, active file content, outline, symbols, recent folders, prefs, and PDF metadata.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          activeFile: { type: "string" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_save_file",
      description: "Save edited LaTeX or BibTeX source file to disk and refresh project symbols.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          filename: { type: "string" },
          content: { type: "string" },
        },
        required: ["filename", "content"],
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_create_file",
      description: "Create a new .tex, .bib, .sty, or .cls file inside the paper directory.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          filename: { type: "string" },
          content: { type: "string" },
        },
        required: ["filename"],
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_compile",
      description: "Compile the main LaTeX document via smart multi-pass TeX with SyncTeX (or single fast pass for live preview).",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          mainFile: { type: "string" },
          engine: { type: "string", enum: ["auto", "pdflatex", "xelatex", "lualatex"] },
          runChktex: { type: "boolean" },
          fast: { type: "boolean" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_get_pdf_chunk",
      description: "Fetch a base64 chunk of the compiled PDF for offline pdf.js vector rendering.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          mainFile: { type: "string" },
          chunkIndex: { type: "number" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_synctex_forward",
      description: "Resolve PDF coordinates for a source file and line via SyncTeX.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          mainFile: { type: "string" },
          activeFile: { type: "string" },
          line: { type: "number" },
          column: { type: "number" },
        },
        required: ["line"],
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_synctex_reverse",
      description: "Resolve source file and line for a PDF page coordinate via SyncTeX.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          mainFile: { type: "string" },
          page: { type: "number" },
          x: { type: "number" },
          y: { type: "number" },
        },
        required: ["page", "x", "y"],
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_poll_status",
      description: "Lightweight mtime polling for live sync with agent edits and compiles.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          mainFile: { type: "string" },
          activeFile: { type: "string" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_pick_folder",
      description:
        "Open a native OS folder selection dialog (Windows Explorer, macOS Finder, or Linux zenity/kdialog) and return the chosen folder path.",
      inputSchema: {
        type: "object",
        properties: {
          initialDir: { type: "string" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_save_prefs",
      description: "Persist LaTeX Studio UI preferences in the plugin data directory.",
      inputSchema: {
        type: "object",
        properties: {
          wordWrap: { type: "boolean" },
          mathPreviewEnabled: { type: "boolean" },
          paperDim: { type: "boolean" },
          splitRatio: { type: "number" },
          enginePref: { type: "string", enum: ["auto", "pdflatex", "xelatex", "lualatex"] },
          autoCompileOnSave: { type: "boolean" },
          livePreview: { type: "boolean" },
          liveDelayMs: { type: "number" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "ls_clean_aux",
      description: "Safely remove LaTeX auxiliary build artifacts while preserving sources, PDF, and SyncTeX.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          mainFile: { type: "string" },
        },
      },
      _meta: { ui: { visibility: ["app"] } },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;
  try {
    if (name === "open_latex_studio" || name === "ls_get_state") {
      const state = await buildState(args.paperDir, args.activeFile);
      const summary = !state.paperDir
        ? "LaTeX Studio ready. Open a folder to begin."
        : `LaTeX Studio ready for ${state.paperDir} (${state.activeFile || state.mainFile}, PDF: ${state.pdfExists ? "yes" : "no"}).`;
      return {
        content: [{ type: "text", text: summary }],
        structuredContent: state,
      };
    }

    if (name === "latex_doctor") {
      const toolNames = ["pdflatex", "xelatex", "lualatex", "bibtex", "biber", "synctex", "chktex", "latexmk"];
      const tools = {};
      for (const t of toolNames) {
        const resolved = resolveBinary(t);
        tools[t] = { available: Boolean(resolved), path: resolved };
      }
      const saved = loadPersistedState();
      const report = {
        ok: Boolean(tools.pdflatex.available || tools.xelatex.available),
        version: SERVER_VERSION,
        nodeVersion: process.version,
        platform: process.platform,
        texDirsFound: getTexSearchDirs().length,
        dataDir: DATA_DIR,
        lastPaperDir: saved.lastPaperDir || "",
        recentDirsCount: saved.recentDirs.length,
        tools,
      };
      const lines = toolNames.map((t) => `${tools[t].available ? "OK" : "MISSING"} ${t}: ${tools[t].path || "-"}`);
      return {
        content: [{ type: "text", text: `LaTeX Doctor (v${SERVER_VERSION}):\n${lines.join("\n")}` }],
        structuredContent: report,
      };
    }

    if (name === "ls_save_file") {
      const dir = resolvePaperDir(args.paperDir);
      if (!dir) throw new Error("No paper directory open");
      const target = safeFilePath(dir, args.filename);
      const text = String(args.content ?? "");
      fs.writeFileSync(target, text, "utf-8");
      const st = getFileStat(target);
      const lower = String(args.filename).toLowerCase();
      const outline = lower.endsWith(".tex") ? extractOutline(text) : [];
      const shouldRefreshSymbols = lower.endsWith(".tex") || lower.endsWith(".bib") || lower.endsWith(".sty");
      const symbols = shouldRefreshSymbols ? collectProjectSymbols(dir, listProjectFiles(dir)) : null;
      return {
        content: [{ type: "text", text: `Saved ${args.filename}` }],
        structuredContent: {
          ok: true,
          filename: args.filename,
          outline,
          ...(symbols ? { bibKeys: symbols.bibKeys, labels: symbols.labels, macros: symbols.macros } : {}),
          fileMtimeMs: st.mtimeMs,
          savedAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
        },
      };
    }

    if (name === "ls_create_file") {
      const dir = resolvePaperDir(args.paperDir);
      if (!dir) throw new Error("No paper directory open");
      let rel = String(args.filename || "").trim().replace(/\\/g, "/");
      if (!rel) throw new Error("Filename cannot be empty");
      if (!/\.(tex|bib|sty|cls)$/i.test(rel)) rel += ".tex";
      const target = safeFilePath(dir, rel);
      if (fs.existsSync(target)) {
        throw new Error(`File already exists: ${rel}`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const initialContent =
        args.content !== undefined
          ? String(args.content)
          : rel.endsWith(".bib")
            ? "% BibTeX entries\n"
            : `% ${rel}\n`;
      fs.writeFileSync(target, initialContent, "utf-8");
      const state = await buildState(dir, rel);
      return {
        content: [{ type: "text", text: `Created ${rel}` }],
        structuredContent: { ok: true, created: rel, state },
      };
    }

    if (name === "ls_compile" || name === "latex_compile") {
      const { paperDir: dir, activeFile: targetFile } = resolvePaperDirAndFile(args.paperDir, args.mainFile);
      if (!dir || !fs.existsSync(dir)) {
        throw new Error(`Paper directory not found: ${dir || "(none)"}`);
      }
      const files = listProjectFiles(dir);
      const mainFile = args.mainFile || detectMainFile(dir, files, targetFile);
      const savedPrefs = loadPersistedState().prefs;
      const engineOpt = args.engine || savedPrefs.enginePref || "auto";
      const result = await runCompile(dir, mainFile, {
        engine: engineOpt,
        runChktex: Boolean(args.runChktex),
        fast: Boolean(args.fast),
      });
      const msg = result.success
        ? `Compiled ${result.mainFile} via ${result.engine} (${result.passes} pass${result.passes > 1 ? "es" : ""}${result.bibTool ? ` + ${result.bibTool}` : ""}) in ${(result.durationMs / 1000).toFixed(1)}s — ${result.warningCount} warning(s)`
        : result.busy
          ? "Compile skipped: another build is already in progress."
          : `Compile failed (${result.engine}, pass ${result.passes}): ${result.errorCount} error(s), ${result.warningCount} warning(s)`;
      return {
        content: [{ type: "text", text: msg }],
        structuredContent: result,
      };
    }

    if (name === "ls_get_pdf_chunk") {
      const dir = resolvePaperDir(args.paperDir);
      if (!dir) throw new Error("No paper directory open");
      const files = listProjectFiles(dir);
      const mainFile = args.mainFile || detectMainFile(dir, files);
      const pdfPath = getPdfPathForMain(dir, mainFile);
      if (!fs.existsSync(pdfPath)) {
        return {
          content: [{ type: "text", text: "PDF not found" }],
          structuredContent: { ok: false, error: "PDF not found" },
        };
      }
      const st = fs.statSync(pdfPath);
      const totalBytes = st.size;
      const totalChunks = Math.max(1, Math.ceil(totalBytes / CHUNK_BYTES));
      const chunkIndex = Math.max(0, Math.min(totalChunks - 1, Number(args.chunkIndex || 0)));
      const start = chunkIndex * CHUNK_BYTES;
      const length = Math.min(CHUNK_BYTES, totalBytes - start);
      const buf = Buffer.alloc(Math.max(0, length));
      if (length > 0) {
        const fd = fs.openSync(pdfPath, "r");
        try {
          fs.readSync(fd, buf, 0, length, start);
        } finally {
          fs.closeSync(fd);
        }
      }
      return {
        content: [{ type: "text", text: `PDF chunk ${chunkIndex + 1}/${totalChunks}` }],
        structuredContent: {
          ok: true,
          chunkBase64: buf.toString("base64"),
          chunkIndex,
          totalChunks,
          totalBytes,
          mtimeMs: st.mtimeMs,
        },
      };
    }

    if (name === "ls_synctex_forward") {
      const dir = resolvePaperDir(args.paperDir);
      if (!dir) {
        return {
          content: [{ type: "text", text: "No paper directory open" }],
          structuredContent: { ok: false, error: "No paper directory open" },
        };
      }
      const files = listProjectFiles(dir);
      const mainFile = args.mainFile || detectMainFile(dir, files, args.activeFile);
      const pdfPath = getPdfPathForMain(dir, mainFile);
      const texFile = safeFilePath(dir, args.activeFile || mainFile);
      const res = await synctexForward(
        pdfPath,
        texFile,
        Number(args.line || 1),
        Number(args.column || 1),
        resolveBinary("synctex")
      );
      return {
        content: [{ type: "text", text: res.ok ? `Forward sync: page ${res.page}` : res.error || "No sync match" }],
        structuredContent: res,
      };
    }

    if (name === "ls_synctex_reverse") {
      const dir = resolvePaperDir(args.paperDir);
      if (!dir) {
        return {
          content: [{ type: "text", text: "No paper directory open" }],
          structuredContent: { ok: false, error: "No paper directory open" },
        };
      }
      const files = listProjectFiles(dir);
      const mainFile = args.mainFile || detectMainFile(dir, files);
      const pdfPath = getPdfPathForMain(dir, mainFile);
      const res = await synctexReverse(
        pdfPath,
        Number(args.page || 1),
        Number(args.x || 0),
        Number(args.y || 0),
        resolveBinary("synctex")
      );
      if (res.ok && res.file) {
        res.relFile = toRelPosix(dir, res.file);
      }
      return {
        content: [{ type: "text", text: res.ok ? `Reverse sync: ${res.relFile || res.file}:${res.line}` : res.error || "No sync match" }],
        structuredContent: res,
      };
    }

    if (name === "ls_pick_folder") {
      const picked = await pickFolderNative(args.initialDir || "");
      return {
        content: [
          {
            type: "text",
            text: picked.folder
              ? `Selected: ${picked.folder}${picked.file ? ` (${picked.file})` : ""}`
              : "Cancelled",
          },
        ],
        structuredContent: {
          ok: true,
          cancelled: !picked.folder,
          folder: picked.folder,
          file: picked.file,
        },
      };
    }

    if (name === "ls_save_prefs") {
      const updated = savePersistedState({ prefs: args });
      return {
        content: [{ type: "text", text: "Preferences saved" }],
        structuredContent: { ok: true, prefs: updated.prefs },
      };
    }

    if (name === "ls_clean_aux") {
      const dir = resolvePaperDir(args.paperDir);
      if (!dir || !fs.existsSync(dir)) {
        return {
          content: [{ type: "text", text: "No paper directory open" }],
          structuredContent: { ok: false, removedCount: 0, removedFiles: [], error: "No paper directory open" },
        };
      }
      const files = listProjectFiles(dir);
      const mainFile = args.mainFile || detectMainFile(dir, files);
      const res = cleanAuxFiles(dir, mainFile);
      return {
        content: [{ type: "text", text: `Cleaned ${res.removedCount} auxiliary file(s).` }],
        structuredContent: res,
      };
    }

    if (name === "ls_poll_status") {
      const dir = resolvePaperDir(args.paperDir);
      if (!dir || !fs.existsSync(dir)) {
        return {
          content: [{ type: "text", text: "No directory" }],
          structuredContent: { ok: false, fileMtimeMs: 0, pdfMtimeMs: 0, pdfExists: false, files: [] },
        };
      }
      const files = listProjectFiles(dir);
      const mainFile = args.mainFile || detectMainFile(dir, files, args.activeFile);
      const activeFile = args.activeFile || mainFile;
      let fileMtimeMs = 0;
      try {
        fileMtimeMs = getFileStat(safeFilePath(dir, activeFile)).mtimeMs;
      } catch {}
      const pdfPath = getPdfPathForMain(dir, mainFile);
      const pdfStat = getFileStat(pdfPath);
      return {
        content: [{ type: "text", text: "Poll OK" }],
        structuredContent: {
          ok: true,
          fileMtimeMs,
          pdfMtimeMs: pdfStat.mtimeMs,
          pdfExists: pdfStat.exists,
          synctexExists: pdfStat.exists && Boolean(resolveSynctexPath(pdfPath)),
          files,
        },
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: `Error: ${err.message}` }],
      structuredContent: { error: err.message },
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
