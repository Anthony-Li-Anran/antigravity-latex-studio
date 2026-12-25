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
import { resolveSynctexPath, synctexForward, synctexReverse } from "./lib/synctex.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://latex-studio/app.html";
const CHUNK_BYTES = 384 * 1024;

const RERUN_RE =
  /Rerun to get|Label\(s\) may have changed|Citation .* undefined|There were undefined references|Table widths have changed|Please \(re\)run/i;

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

function loadPersistedState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8")) || {};
    }
  } catch {}
  return {};
}

function savePersistedState(patch) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const next = { ...loadPersistedState(), ...patch };
    fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2), "utf-8");
  } catch {}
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

function resolvePaperDir(inputDir) {
  const explicit = inputDir && String(inputDir).trim();
  if (explicit) return path.resolve(explicit);
  const envDir = process.env.LATEX_STUDIO_DIR && process.env.LATEX_STUDIO_DIR.trim();
  if (envDir) return path.resolve(envDir);
  const saved = loadPersistedState();
  if (saved.lastPaperDir && typeof saved.lastPaperDir === "string" && fs.existsSync(saved.lastPaperDir)) {
    return path.resolve(saved.lastPaperDir);
  }
  return "";
}

function toRelPosix(paperDir, targetPath) {
  const rel = path.relative(path.resolve(paperDir), path.resolve(targetPath));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.replace(/\\/g, "/");
}

function safeFilePath(paperDir, relPath) {
  const raw = String(relPath || "").trim().replace(/\\/g, "/");
  if (!raw || raw.startsWith("/") || /^[a-zA-Z]:/.test(raw) || raw.includes("\0")) {
    throw new Error(`Invalid file path: ${relPath}`);
  }
  const root = path.resolve(paperDir);
  const full = path.resolve(root, raw);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes project directory: ${relPath}`);
  }
  return full;
}

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  "build",
  "dist",
  "__pycache__",
  ".venv",
]);
const PROJECT_EXTS = new Set([".tex", ".bib", ".sty", ".cls", ".bst"]);

function discoverIncludedFiles(paperDir, startFile, knownSet, visited = new Set()) {
  if (!startFile || visited.has(startFile)) return;
  visited.add(startFile);
  let full;
  try {
    full = safeFilePath(paperDir, startFile);
    if (!fs.existsSync(full)) return;
  } catch {
    return;
  }
  let text = "";
  try {
    text = fs.readFileSync(full, "utf-8");
  } catch {
    return;
  }
  const stripped = text.replace(/(^|[^\\])%.*/gm, "$1");
  const incRe = /\\(?:input|include|subfile|addbibresource|bibliography)\s*(?:\[[^\]]*\])?\{([^}]+)\}/g;
  let m;
  while ((m = incRe.exec(stripped)) !== null) {
    const rawList = m[1].split(",").map((s) => s.trim()).filter(Boolean);
    const isBib = m[0].startsWith("\\bibliography") || m[0].startsWith("\\addbibresource");
    for (const raw of rawList) {
      const candidates = isBib
        ? [raw, raw.endsWith(".bib") ? raw : `${raw}.bib`]
        : [raw, raw.endsWith(".tex") ? raw : `${raw}.tex`];
      for (const cand of candidates) {
        try {
          const absCand = path.resolve(path.dirname(full), cand);
          if (fs.existsSync(absCand) && fs.statSync(absCand).isFile()) {
            const rel = toRelPosix(paperDir, absCand);
            if (rel && !rel.startsWith(".")) {
              knownSet.add(rel);
              if (rel.endsWith(".tex")) {
                discoverIncludedFiles(paperDir, rel, knownSet, visited);
              }
            }
            break;
          }
          // Also check relative to paperDir root
          const absRoot = path.resolve(paperDir, cand);
          if (fs.existsSync(absRoot) && fs.statSync(absRoot).isFile()) {
            const rel = toRelPosix(paperDir, absRoot);
            if (rel && !rel.startsWith(".")) {
              knownSet.add(rel);
              if (rel.endsWith(".tex")) {
                discoverIncludedFiles(paperDir, rel, knownSet, visited);
              }
            }
            break;
          }
        } catch {}
      }
    }
  }
}

function listProjectFiles(paperDir, maxDepth = 5) {
  if (!paperDir || !fs.existsSync(paperDir)) return [];
  const fileSet = new Set();

  function walk(dir, prefix, depth) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (
        ent.name.startsWith(".") ||
        ent.name.startsWith("_studio_page") ||
        ent.name.startsWith("example_")
      ) {
        continue;
      }
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (depth < maxDepth && !IGNORED_DIRS.has(ent.name) && !ent.name.startsWith("_minted")) {
          walk(path.join(dir, ent.name), rel, depth + 1);
        }
      } else if (ent.isFile()) {
        if (PROJECT_EXTS.has(path.extname(ent.name).toLowerCase())) {
          fileSet.add(rel);
        }
      }
    }
  }

  walk(paperDir, "", 0);
  const initialMain = detectMainFile(paperDir, Array.from(fileSet));
  if (initialMain) {
    discoverIncludedFiles(paperDir, initialMain, fileSet);
  }

  return Array.from(fileSet).sort((a, b) => {
    const rank = (x) => {
      if (x === "main.tex") return 0;
      if (x.endsWith(".tex") && !x.includes("/")) return 1;
      if (x.endsWith(".tex")) return 2;
      if (x.endsWith(".bib")) return 3;
      if (x.endsWith(".sty") || x.endsWith(".cls")) return 4;
      return 5;
    };
    return rank(a) - rank(b) || a.localeCompare(b);
  });
}

function detectRootFromDirectives(paperDir, relFile) {
  if (!relFile || !paperDir) return null;
  try {
    const full = safeFilePath(paperDir, relFile);
    if (!fs.existsSync(full)) return null;
    const head = fs.readFileSync(full, "utf-8").slice(0, 4096);
    const rootM = head.match(/^%\s*!TEX\s+root\s*=\s*(.+)$/im);
    if (rootM) {
      const absRoot = path.resolve(path.dirname(full), rootM[1].trim());
      if (fs.existsSync(absRoot)) {
        const rel = toRelPosix(paperDir, absRoot);
        if (rel) return rel;
      }
    }
    const subM = head.match(/\\documentclass\s*\[([^\]]+)\]\s*\{subfiles\}/i);
    if (subM) {
      const absRoot = path.resolve(path.dirname(full), subM[1].trim());
      if (fs.existsSync(absRoot)) {
        const rel = toRelPosix(paperDir, absRoot);
        if (rel) return rel;
      }
    }
  } catch {}
  return null;
}

function detectMainFile(paperDir, files, preferredFile = "") {
  if (preferredFile) {
    const directed = detectRootFromDirectives(paperDir, preferredFile);
    if (directed) return directed;
  }
  if (files.includes("main.tex")) return "main.tex";
  const texFiles = files.filter((f) => f.endsWith(".tex"));
  for (const f of texFiles) {
    try {
      const head = fs.readFileSync(path.join(paperDir, f), "utf-8").slice(0, 4096);
      if (/\\documentclass(\[[^\]]*\])?\{/.test(head) && !/\\documentclass\[[^\]]*\]\{subfiles\}/i.test(head)) {
        return f;
      }
    } catch {}
  }
  return texFiles[0] || "main.tex";
}

function cleanLatexTitle(raw) {
  return raw
    .replace(/\\(?:texttt|textbf|textit|emph|mathrm|mathcal|textsc)\{([^}]*)\}/g, "$1")
    .replace(/\\texorpdfstring\{([^}]*)\}\{[^}]*\}/g, "$1")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractOutline(texContent) {
  const lines = texContent.split(/\r?\n/);
  const outline = [];
  const secRe = /\\(part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]+)\}/;
  const absRe = /\\begin\{abstract\}/;
  const appRe = /\\appendix\b/;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/(^|[^\\])%.*/, "$1");
    if (absRe.test(line)) {
      outline.push({ level: 1, title: "Abstract", line: i + 1, kind: "abstract" });
      continue;
    }
    if (appRe.test(line)) {
      outline.push({ level: 1, title: "Appendix", line: i + 1, kind: "appendix" });
      continue;
    }
    const m = line.match(secRe);
    if (m) {
      const kind = m[1];
      const level =
        kind === "part" || kind === "chapter" || kind === "section" ? 1 : kind === "subsection" ? 2 : 3;
      outline.push({
        level,
        title: cleanLatexTitle(m[2]) || m[2].trim(),
        line: i + 1,
        kind,
      });
    }
  }
  return outline;
}

function normalizeDiagnosticFile(rawFile, paperDir, fallbackFile) {
  if (!rawFile) return fallbackFile || "";
  const clean = String(rawFile).trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!paperDir) return clean;
  try {
    const abs = path.isAbsolute(clean) ? path.resolve(clean) : path.resolve(paperDir, clean);
    const rel = toRelPosix(paperDir, abs);
    return rel || clean;
  } catch {
    return clean;
  }
}

function parseDiagnostics(logText, paperDir, mainFile) {
  const lines = String(logText || "").split(/\r?\n/);
  const items = [];
  const seen = new Set();

  const pushItem = (item) => {
    const normalized = {
      ...item,
      file: normalizeDiagnosticFile(item.file, paperDir, mainFile),
    };
    const key = `${normalized.severity}:${normalized.file}:${normalized.line ?? ""}:${normalized.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(normalized);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // File-line-error format: "./sections/intro.tex:142: Undefined control sequence."
    const fle = line.match(/^([^:\r\n]*?\.(?:tex|sty|cls|bib)):(\d+):\s+(.+)$/);
    if (fle) {
      let detail = "";
      for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
        const lm = lines[j].match(/^l\.(\d+)\s*(.*)$/);
        if (lm) {
          detail = lm[2].trim();
          break;
        }
      }
      pushItem({
        severity: "error",
        file: fle[1],
        line: Number(fle[2]),
        message: fle[3].trim(),
        detail,
      });
      continue;
    }

    // Fatal LaTeX error: "! <message>" followed within a few lines by "l.<num> <context>"
    if (line.startsWith("! ")) {
      const msg = line.slice(2).trim();
      let errLine = null;
      let detail = "";
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
        const lm = lines[j].match(/^l\.(\d+)\s*(.*)$/);
        if (lm) {
          errLine = Number(lm[1]);
          detail = lm[2].trim();
          break;
        }
      }
      pushItem({ severity: "error", file: mainFile, message: msg, line: errLine, detail });
      continue;
    }

    // Overfull \hbox
    const overfull = line.match(/Overfull \\hbox \(([^)]+)\).*lines?\s+(\d+)/);
    if (overfull) {
      pushItem({
        severity: "warning",
        file: mainFile,
        message: `Overfull \\hbox (${overfull[1]})`,
        line: Number(overfull[2]),
      });
      continue;
    }

    // LaTeX / Package / Class warnings
    if (/^(LaTeX|Package\s+\S+|Class\s+\S+)\s+Warning:/.test(line)) {
      let fullMsg = line.trim();
      if (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) {
        fullMsg += " " + lines[i + 1].trim();
      }
      const lm = fullMsg.match(/on input line (\d+)/i);
      pushItem({
        severity: "warning",
        file: mainFile,
        message: fullMsg.replace(/\s+/g, " "),
        line: lm ? Number(lm[1]) : null,
      });
      continue;
    }

    // Undefined citations/references
    if (/Undefined|Multiply defined|There were undefined/i.test(line) && !line.startsWith("(")) {
      const lm = line.match(/on input line (\d+)/i);
      pushItem({
        severity: "warning",
        file: mainFile,
        message: line.trim(),
        line: lm ? Number(lm[1]) : null,
      });
    }
  }

  return items.slice(0, 80);
}

function detectTexEngine(paperDir, mainFile) {
  try {
    const head = fs.readFileSync(path.join(paperDir, mainFile), "utf-8").slice(0, 12288);
    const progM = head.match(/^%\s*!TEX\s+program\s*=\s*(pdflatex|xelatex|lualatex)\b/im);
    if (progM) return progM[1].toLowerCase();
    if (/\\usepackage(\[[^\]]*\])?\{[^}]*(xeCJK|fontspec|ctex|polyglossia)[^}]*\}/.test(head)) {
      return "xelatex";
    }
    if (/\\usepackage(\[[^\]]*\])?\{[^}]*(luacode|luatexbase|luamplib)[^}]*\}/.test(head)) {
      return "lualatex";
    }
  } catch {}
  return "pdflatex";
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

function parseChktexOutput(stdout, paperDir, mainFile) {
  const items = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const m = line.match(/^(.+?):(\d+):(.+)$/);
    if (!m) continue;
    items.push({
      severity: "warning",
      file: normalizeDiagnosticFile(m[1], paperDir, mainFile),
      line: Number(m[2]),
      message: `[chktex] ${m[3].trim()}`,
    });
    if (items.length >= 25) break;
  }
  return items;
}

async function runCompile(paperDir, requestedMain = "main.tex", opts = {}) {
  const startedAt = Date.now();
  const files = listProjectFiles(paperDir);
  const mainFile = detectMainFile(paperDir, files, requestedMain) || requestedMain || "main.tex";
  const mainBase = path.basename(mainFile).replace(/\.tex$/i, "");
  const mainDirRel = path.dirname(mainFile);
  const buildDir = mainDirRel && mainDirRel !== "." ? path.join(paperDir, mainDirRel) : paperDir;
  const mainFileName = path.basename(mainFile);
  const engine = opts.engine || detectTexEngine(paperDir, mainFile);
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
  let diagnostics = parseDiagnostics(finalLog, paperDir, mainFile);
  const p1Errors = diagnostics.filter((d) => d.severity === "error").length;
  const p1Fatal = !s1.ok && (p1Errors > 0 || finalLog.split(/\r?\n/).some((l) => l.startsWith("! ")));

  // Only run bibliography & extra passes when Pass 1 didn't hit a fatal error
  if (!p1Fatal) {
    const bcfPath = path.join(buildDir, `${mainBase}.bcf`);
    const auxPath = path.join(buildDir, `${mainBase}.aux`);
    const hasBibFile = files.some((f) => f.endsWith(".bib"));
    let ranBib = false;

    if (fs.existsSync(bcfPath)) {
      const sb = await runStep("biber", [mainBase]);
      bibTool = "biber";
      bibOut = sb.out;
      ranBib = true;
    } else if (hasBibFile && fs.existsSync(auxPath)) {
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
      diagnostics = parseDiagnostics(finalLog, paperDir, mainFile);
      const p2Errors = diagnostics.filter((d) => d.severity === "error").length;
      const p2Fatal = !s2.ok && (p2Errors > 0 || finalLog.split(/\r?\n/).some((l) => l.startsWith("! ")));

      const needPass3 = !p2Fatal && (ranBib || RERUN_RE.test(finalLog));
      if (needPass3) {
        const s3 = await runStep(engine, engineArgs);
        passes = 3;
        finalLog = s3.out || finalLog;
        diagnostics = parseDiagnostics(finalLog, paperDir, mainFile);
      }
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
  const logTail = [
    `--- ${engine} (${passes} pass${passes > 1 ? "es" : ""}${bibTool ? ` + ${bibTool}` : ""}) ---`,
    bibOut ? `\n[${bibTool}]\n${bibOut.trim().split(/\r?\n/).slice(-14).join("\n")}\n` : "",
    logLines.slice(-75).join("\n"),
  ]
    .filter(Boolean)
    .join("\n");

  return {
    success: pdfStat.exists && !hasFatal,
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
}

function collectProjectSymbols(paperDir, files) {
  const bibKeys = [];
  const seenBib = new Set();
  const labels = [];
  const seenLabels = new Set();

  for (const rel of files) {
    let full;
    try {
      full = safeFilePath(paperDir, rel);
      if (!fs.existsSync(full)) continue;
    } catch {
      continue;
    }
    const lower = rel.toLowerCase();
    if (lower.endsWith(".bib") && bibKeys.length < 600) {
      let text = "";
      try {
        text = fs.readFileSync(full, "utf-8");
      } catch {
        continue;
      }
      const entryRe = /@\s*[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n\s*@|\s*$)/g;
      let m;
      while ((m = entryRe.exec(text)) !== null && bibKeys.length < 600) {
        const key = m[1].trim();
        if (!key || seenBib.has(key)) continue;
        seenBib.add(key);
        const body = m[2] || "";
        const titleM = body.match(/\btitle\s*=\s*(?:\{([\s\S]*?)\}|"([\s\S]*?)")/i);
        const authorM = body.match(/\bauthor\s*=\s*(?:\{([\s\S]*?)\}|"([\s\S]*?)")/i);
        const yearM = body.match(/\byear\s*=\s*(?:\{?\s*(\d{4})\s*\}?|"(\d{4})")/i);
        const cleanVal = (s) => String(s || "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
        bibKeys.push({
          key,
          title: cleanVal(titleM?.[1] || titleM?.[2] || ""),
          author: cleanVal(authorM?.[1] || authorM?.[2] || "").split(" and ")[0] || "",
          year: yearM?.[1] || yearM?.[2] || "",
        });
      }
    } else if (lower.endsWith(".tex") && labels.length < 800) {
      let text = "";
      try {
        text = fs.readFileSync(full, "utf-8");
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      const lblRe = /\\label\{([^}]+)\}/g;
      for (let i = 0; i < lines.length && labels.length < 800; i++) {
        const clean = lines[i].replace(/(^|[^\\])%.*/, "$1");
        let m;
        while ((m = lblRe.exec(clean)) !== null) {
          const label = m[1].trim();
          if (label && !seenLabels.has(label)) {
            seenLabels.add(label);
            labels.push({ label, file: rel, line: i + 1 });
          }
        }
      }
    }
  }
  return { bibKeys, labels };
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
    "root.attributes('-topmost', True)",
    "init = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else None",
    "folder = filedialog.askdirectory(parent=root, title='Select LaTeX paper folder', initialdir=init, mustexist=True)",
    "root.destroy()",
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

  // Windows: Python Tk invokes native Win11 IFileOpenDialog (FOS_PICKFOLDERS)
  if (process.platform === "win32") {
    const pyBin = findPythonBinary();
    if (pyBin) {
      try {
        return await pickFolderWithPython(pyBin, safeInit);
      } catch {
        // fall through to WPF OpenFileDialog
      }
    }

    // Fallback: modern WPF OpenFileDialog (ValidateNames=$true preserves Win11 Explorer UI)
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

function getPdfPathForMain(paperDir, mainFile) {
  const mainBase = path.basename(mainFile).replace(/\.tex$/i, "");
  const mainDirRel = path.dirname(mainFile);
  const buildDir = mainDirRel && mainDirRel !== "." ? path.join(paperDir, mainDirRel) : paperDir;
  return path.join(buildDir, `${mainBase}.pdf`);
}

async function buildState(paperDirInput, activeFile) {
  const dir = resolvePaperDir(paperDirInput);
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
      fileMtimeMs: 0,
      pdfExists: false,
      pdfMtimeMs: 0,
      pdfSizeBytes: 0,
      synctexExists: false,
    };
  }
  const exists = fs.existsSync(dir);
  if (exists) {
    savePersistedState({ lastPaperDir: dir });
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
  const { bibKeys, labels } = exists ? collectProjectSymbols(dir, files) : { bibKeys: [], labels: [] };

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
    fileMtimeMs,
    pdfExists: pdfStat.exists,
    pdfMtimeMs: pdfStat.mtimeMs,
    pdfSizeBytes: pdfStat.size,
    synctexExists,
  };
}

const server = new Server(
  { name: "latex-studio", version: "3.3.0" },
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
            description: "Optional path to the LaTeX paper directory.",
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
            description: "Path to the LaTeX paper directory (defaults to last opened directory).",
          },
          mainFile: {
            type: "string",
            description: "Optional main .tex file relative to paperDir.",
          },
          runChktex: {
            type: "boolean",
            description: "Optional: also run chktex static lint warnings.",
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
      description: "Read project files list, active file content, outline, and PDF metadata.",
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
      description: "Save edited LaTeX or BibTeX source file to disk.",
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
      description: "Create a new .tex or .bib file inside the paper directory.",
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
      description: "Compile the main LaTeX document via smart multi-pass TeX with SyncTeX.",
      inputSchema: {
        type: "object",
        properties: {
          paperDir: { type: "string" },
          mainFile: { type: "string" },
          runChktex: { type: "boolean" },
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
      description: "Open a native OS folder selection dialog (Windows Explorer, macOS Finder, or Linux zenity/kdialog) and return the chosen folder path.",
      inputSchema: {
        type: "object",
        properties: {
          initialDir: { type: "string" },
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
        nodeVersion: process.version,
        platform: process.platform,
        texDirsFound: getTexSearchDirs().length,
        dataDir: DATA_DIR,
        lastPaperDir: saved.lastPaperDir || "",
        tools,
      };
      const lines = toolNames.map((t) => `${tools[t].available ? "OK" : "MISSING"} ${t}: ${tools[t].path || "-"}`);
      return {
        content: [{ type: "text", text: `LaTeX Doctor:\n${lines.join("\n")}` }],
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
      const outline = target.endsWith(".tex") ? extractOutline(text) : [];
      return {
        content: [{ type: "text", text: `Saved ${args.filename}` }],
        structuredContent: {
          ok: true,
          filename: args.filename,
          outline,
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
      const dir = resolvePaperDir(args.paperDir);
      if (!dir || !fs.existsSync(dir)) {
        throw new Error(`Paper directory not found: ${dir || "(none)"}`);
      }
      const files = listProjectFiles(dir);
      const mainFile = args.mainFile || detectMainFile(dir, files);
      const result = await runCompile(dir, mainFile, { runChktex: Boolean(args.runChktex) });
      const msg = result.success
        ? `Compiled ${result.mainFile} via ${result.engine} (${result.passes} pass${result.passes > 1 ? "es" : ""}${result.bibTool ? ` + ${result.bibTool}` : ""}) in ${(result.durationMs / 1000).toFixed(1)}s — ${result.warningCount} warning(s)`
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
      if (!dir) return { content: [{ type: "text", text: "No paper directory open" }], structuredContent: { ok: false, error: "No paper directory open" } };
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
      if (!dir) return { content: [{ type: "text", text: "No paper directory open" }], structuredContent: { ok: false, error: "No paper directory open" } };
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
