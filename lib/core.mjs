import fs from "node:fs";
import path from "node:path";

export const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  "build",
  "dist",
  "__pycache__",
  ".venv",
]);

export const PROJECT_EXTS = new Set([".tex", ".bib", ".sty", ".cls", ".bst"]);

export const AUX_EXTS = [
  ".aux",
  ".log",
  ".out",
  ".toc",
  ".bbl",
  ".blg",
  ".bcf",
  ".run.xml",
  ".fls",
  ".fdb_latexmk",
  ".nav",
  ".snm",
  ".vrb",
  ".lof",
  ".lot",
  ".idx",
  ".ilg",
  ".ind",
  ".brf",
  ".xdv",
];

function normForCompare(p) {
  const abs = path.resolve(p);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

export function toRelPosix(paperDir, targetPath) {
  const rel = path.relative(path.resolve(paperDir), path.resolve(targetPath));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.replace(/\\/g, "/");
}

function realpathOrNearest(targetPath) {
  let cur = path.resolve(targetPath);
  const tail = [];
  while (true) {
    try {
      if (fs.existsSync(cur)) {
        const real = fs.realpathSync(cur);
        return tail.length ? path.join(real, ...tail.reverse()) : real;
      }
    } catch {
      // keep walking up
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.push(path.basename(cur));
    cur = parent;
  }
  return path.resolve(targetPath);
}

/**
 * Confinement-safe path resolver with both lexical and realpath symlink escape protection.
 */
export function safeFilePath(paperDir, relPath) {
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

  // Symlink escape protection via realpath of root and target (or nearest existing ancestor)
  const realRoot = realpathOrNearest(root);
  const realTarget = realpathOrNearest(full);
  const rootCmp = normForCompare(realRoot);
  const targetCmp = normForCompare(realTarget);
  const relReal = path.relative(rootCmp, targetCmp);
  if (!relReal || relReal.startsWith("..") || path.isAbsolute(relReal)) {
    throw new Error(`Symlink escapes project directory: ${relPath}`);
  }

  return full;
}

/**
 * Resolve an input path that may be either a folder or a .tex/.bib file inside a folder.
 */
export function resolvePaperTarget(inputPath, activeFile = "") {
  const explicit = inputPath && String(inputPath).trim();
  const explicitActive = activeFile && String(activeFile).trim();
  if (!explicit) return { paperDir: "", activeFile: explicitActive || "" };

  const abs = path.resolve(explicit);
  try {
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      return {
        paperDir: path.dirname(abs),
        activeFile: explicitActive || path.basename(abs),
      };
    }
  } catch {
    // treat as directory path
  }
  return { paperDir: abs, activeFile: explicitActive || "" };
}

export function discoverIncludedFiles(paperDir, startFile, knownSet, visited = new Set()) {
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
              // Ensure realpath confinement before adding
              safeFilePath(paperDir, rel);
              knownSet.add(rel);
              if (rel.endsWith(".tex")) {
                discoverIncludedFiles(paperDir, rel, knownSet, visited);
              }
            }
            break;
          }
          const absRoot = path.resolve(paperDir, cand);
          if (fs.existsSync(absRoot) && fs.statSync(absRoot).isFile()) {
            const rel = toRelPosix(paperDir, absRoot);
            if (rel && !rel.startsWith(".")) {
              safeFilePath(paperDir, rel);
              knownSet.add(rel);
              if (rel.endsWith(".tex")) {
                discoverIncludedFiles(paperDir, rel, knownSet, visited);
              }
            }
            break;
          }
        } catch {
          // skip escaping or unreadable paths
        }
      }
    }
  }
}

export function listProjectFiles(paperDir, maxDepth = 5) {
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
      if (ent.name.startsWith(".") || ent.name.startsWith("_studio_page")) {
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

export function detectRootFromDirectives(paperDir, relFile) {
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
  } catch {
    // ignore invalid directive target
  }
  return null;
}

export function detectMainFile(paperDir, files, preferredFile = "") {
  if (preferredFile) {
    const directed = detectRootFromDirectives(paperDir, preferredFile);
    if (directed) return directed;
  }
  if (files.includes("main.tex")) return "main.tex";
  const texFiles = files.filter((f) => f.endsWith(".tex"));
  for (const f of texFiles) {
    try {
      const head = fs.readFileSync(safeFilePath(paperDir, f), "utf-8").slice(0, 4096);
      if (/\\documentclass(\[[^\]]*\])?\{/.test(head) && !/\\documentclass\[[^\]]*\]\{subfiles\}/i.test(head)) {
        return f;
      }
    } catch {
      // skip unreadable
    }
  }
  return texFiles[0] || "main.tex";
}

export function detectTexEngine(paperDir, mainFile) {
  try {
    const head = fs.readFileSync(safeFilePath(paperDir, mainFile), "utf-8").slice(0, 12288);
    const progM = head.match(/^%\s*!TEX\s+program\s*=\s*(pdflatex|xelatex|lualatex)\b/im);
    if (progM) return progM[1].toLowerCase();
    if (/\\usepackage(\[[^\]]*\])?\{[^}]*(xeCJK|fontspec|ctex|polyglossia)[^}]*\}/.test(head)) {
      return "xelatex";
    }
    if (/\\usepackage(\[[^\]]*\])?\{[^}]*(luacode|luatexbase|luamplib)[^}]*\}/.test(head)) {
      return "lualatex";
    }
  } catch {
    // default fallback
  }
  return "pdflatex";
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

export function extractOutline(texContent) {
  const lines = String(texContent || "").split(/\r?\n/);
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

export function normalizeDiagnosticFile(rawFile, paperDir, fallbackFile) {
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

export function parseDiagnostics(logText, paperDir, mainFile, bibOut = "") {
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

  // BibTeX / Biber diagnostics
  if (bibOut) {
    const bibLines = String(bibOut).split(/\r?\n/);
    for (const raw of bibLines) {
      const line = raw.trim();
      if (!line) continue;
      if (/^ERROR\s*-\s*/.test(line)) {
        pushItem({
          severity: "error",
          file: mainFile,
          line: null,
          message: `[biber] ${line.replace(/^ERROR\s*-\s*/, "")}`,
        });
      } else if (/^WARN\s*-\s*/.test(line)) {
        pushItem({
          severity: "warning",
          file: mainFile,
          line: null,
          message: `[biber] ${line.replace(/^WARN\s*-\s*/, "")}`,
        });
      } else if (/^I couldn't open database file/i.test(line) || /^Repeated entry/i.test(line)) {
        pushItem({
          severity: "error",
          file: mainFile,
          line: null,
          message: `[bibtex] ${line}`,
        });
      } else if (/^Warning--/.test(line) || /^I found no \\citation/i.test(line)) {
        pushItem({
          severity: "warning",
          file: mainFile,
          line: null,
          message: `[bibtex] ${line.replace(/^Warning--/, "")}`,
        });
      }
    }
  }

  return items.slice(0, 80);
}

export function parseChktexOutput(stdout, paperDir, mainFile) {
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

export function extractMacrosFromText(text, macros = {}, maxCount = 250) {
  const sample = String(text || "").slice(0, 32000).replace(/(^|[^\\])%.*/gm, "$1");
  const addMacro = (name, body) => {
    if (Object.keys(macros).length >= maxCount && !(name in macros)) return;
    if (!name || !name.startsWith("\\")) return;
    macros[name] = body;
  };

  let m;
  const re0 = /\\(?:re|provide)?newcommand\*?\{\s*(\\[a-zA-Z]+)\s*\}\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  while ((m = re0.exec(sample)) !== null) {
    addMacro(m[1], m[2]);
  }
  const re1 = /\\(?:re|provide)?newcommand\*?\{\s*(\\[a-zA-Z]+)\s*\}\[1\]\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  while ((m = re1.exec(sample)) !== null) {
    addMacro(m[1], m[2]);
  }
  const reOp = /\\DeclareMathOperator\*?\{\s*(\\[a-zA-Z]+)\s*\}\{([^}]+)\}/g;
  while ((m = reOp.exec(sample)) !== null) {
    addMacro(m[1], `\\operatorname{${m[2]}}`);
  }
  return macros;
}

export function collectProjectSymbols(paperDir, files) {
  const bibKeys = [];
  const seenBib = new Set();
  const labels = [];
  const seenLabels = new Set();
  const macros = {};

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
    } else if (lower.endsWith(".tex") || lower.endsWith(".sty")) {
      let text = "";
      try {
        text = fs.readFileSync(full, "utf-8");
      } catch {
        continue;
      }
      if (Object.keys(macros).length < 250) {
        extractMacrosFromText(text, macros, 250);
      }
      if (lower.endsWith(".tex") && labels.length < 800) {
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
  }
  return { bibKeys, labels, macros };
}

/**
 * Safely remove standard TeX auxiliary build artifacts while preserving sources, PDF, and SyncTeX.
 */
export function cleanAuxFiles(paperDir, mainFile = "main.tex") {
  const root = path.resolve(paperDir);
  if (!fs.existsSync(root)) {
    return { ok: false, removedCount: 0, removedFiles: [], error: "Paper directory not found" };
  }
  const mainBase = path.basename(mainFile).replace(/\.tex$/i, "");
  const mainDirRel = path.dirname(mainFile);
  const buildDir = mainDirRel && mainDirRel !== "." ? path.join(root, mainDirRel) : root;
  const removedFiles = [];

  const removeIfExists = (absPath) => {
    try {
      if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        fs.unlinkSync(absPath);
        const rel = toRelPosix(root, absPath) || path.basename(absPath);
        removedFiles.push(rel);
      }
    } catch {
      // ignore locked/unremovable files
    }
  };

  for (const ext of AUX_EXTS) {
    removeIfExists(path.join(buildDir, `${mainBase}${ext}`));
  }

  // Also remove *.aux in direct subdirectories matching sibling .tex files (from \include)
  try {
    const entries = fs.readdirSync(buildDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || IGNORED_DIRS.has(ent.name)) continue;
      const subDir = path.join(buildDir, ent.name);
      let subEntries;
      try {
        subEntries = fs.readdirSync(subDir, { withFileTypes: true });
      } catch {
        continue;
      }
      const texStems = new Set(
        subEntries
          .filter((s) => s.isFile() && s.name.toLowerCase().endsWith(".tex"))
          .map((s) => s.name.slice(0, -4))
      );
      for (const stem of texStems) {
        removeIfExists(path.join(subDir, `${stem}.aux`));
      }
    }
  } catch {
    // ignore subdir scan errors
  }

  return {
    ok: true,
    removedCount: removedFiles.length,
    removedFiles,
  };
}
