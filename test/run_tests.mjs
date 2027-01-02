import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  cleanAuxFiles,
  collectProjectSymbols,
  detectMainFile,
  detectTexEngine,
  extractOutline,
  listProjectFiles,
  parseDiagnostics,
  resolvePaperTarget,
  safeFilePath,
} from "../lib/core.mjs";
import { parseSynctexLayout } from "../lib/synctex.mjs";
import { checkBibBraces, lintLatexDocument } from "../src/latex_lint.js";
import { extractMacros, findEnclosingMath } from "../src/math_preview.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const ALLOWED_PLUGIN_FIELDS = new Set([
  "name",
  "displayName",
  "version",
  "description",
  "logo",
  "author",
  "homepage",
  "repository",
  "suggestedPrompts",
  "disabled",
]);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

function listTrackedCandidateFiles(dir, prefix = "") {
  const results = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === ".git") continue;
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) results.push(...listTrackedCandidateFiles(full, rel));
    else if (ent.isFile()) results.push({ rel, full });
  }
  return results;
}

/* ==================== 1. PLUGIN & MARKETPLACE COMPLIANCE ==================== */

test("plugin.json conforms to Antigravity schema and version 3.5.0", () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, "plugin.json"), "utf-8"));
  for (const key of Object.keys(plugin)) {
    assert.ok(ALLOWED_PLUGIN_FIELDS.has(key), `Unexpected top-level field in plugin.json: ${key}`);
  }
  assert.match(plugin.name, /^[a-z0-9-]+$/);
  assert.equal(plugin.displayName, "LaTeX Studio");
  assert.equal(plugin.version, "3.5.0");
  assert.ok(plugin.description && plugin.description.length > 10);
  assert.ok(Array.isArray(plugin.suggestedPrompts) && plugin.suggestedPrompts.length === 3);
  assert.ok(fs.existsSync(path.join(ROOT, plugin.logo)), "Logo file missing");
});

test("mcp_config.json uses portable PLUGIN_ROOT and PLUGIN_DATA placeholders", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "mcp_config.json"), "utf-8"));
  const srv = cfg.mcpServers?.["latex-studio"];
  assert.ok(srv, "Missing mcpServers.latex-studio");
  assert.equal(srv.command, "node");
  assert.ok(srv.args.some((a) => a.includes("${PLUGIN_ROOT}/dist/server.mjs")));
  assert.ok(srv.args.some((a) => a.includes("${PLUGIN_DATA}")));
});

test("bundled SKILL.md has valid frontmatter", () => {
  const skillPath = path.join(ROOT, "skills", "latex-studio", "SKILL.md");
  assert.ok(fs.existsSync(skillPath), "Missing skills/latex-studio/SKILL.md");
  const text = fs.readFileSync(skillPath, "utf-8");
  assert.match(text, /^---\r?\n[\s\S]*?\bname:\s*latex-studio\b[\s\S]*?\bdescription:/);
});

test("assets/logo.svg is valid square SVG with viewBox", () => {
  const svg = fs.readFileSync(path.join(ROOT, "assets", "logo.svg"), "utf-8");
  assert.match(svg, /<svg[^>]*width="128"[^>]*height="128"/);
  assert.match(svg, /viewBox="0 0 960 960"/);
});

test("zero forbidden strings or personal hardcoded paths across source/docs", () => {
  const files = listTrackedCandidateFiles(ROOT).filter((f) => {
    if (f.rel.startsWith("dist/")) return false;
    if (f.rel === "test/run_tests.mjs") return false;
    return /\.(mjs|js|css|json|md|svg)$/.test(f.rel);
  });
  const forbidden = [
    /\bprism\b/i,
    /Users[\\/]+1\b/i,
    /D:\\Texstudio/i,
    /E:\\Node\.js/i,
    /E:\\Research/i,
  ];
  for (const f of files) {
    const text = fs.readFileSync(f.full, "utf-8");
    for (const rx of forbidden) {
      assert.equal(rx.test(text), false, `Forbidden pattern ${rx} found in ${f.rel}`);
    }
  }
});

test("dist bundles satisfy CSP, size limit, font inlining, and DOM ID parity", () => {
  const serverPath = path.join(ROOT, "dist", "server.mjs");
  const appPath = path.join(ROOT, "dist", "app.html");
  assert.ok(fs.existsSync(serverPath), "dist/server.mjs missing");
  assert.ok(fs.existsSync(appPath), "dist/app.html missing");

  const html = fs.readFileSync(appPath, "utf-8");
  const htmlBytes = Buffer.byteLength(html, "utf-8");
  assert.ok(htmlBytes > 100_000 && htmlBytes < 10 * 1024 * 1024, `Unexpected app.html size: ${htmlBytes}`);
  assert.equal(/<script[^>]+src=/i.test(html), false, "External script tag violates default-src 'none'");
  assert.equal(/<link[^>]+href="https?:/i.test(html), false, "External link tag violates default-src 'none'");
  assert.ok(html.includes("data:font/woff2;base64,"), "KaTeX base64 woff2 font missing");

  // Every $("id") reference in src/app.js must exist as id="..." in dist/app.html
  // (excluding dynamic elements created at runtime via innerHTML)
  const runtimeDynamicIds = new Set(["btnEmptyBrowse"]);
  const appJs = fs.readFileSync(path.join(ROOT, "src", "app.js"), "utf-8");
  const idsInJs = new Set();
  for (const m of appJs.matchAll(/\$\(\s*"([^"]+)"\s*\)/g)) {
    idsInJs.add(m[1]);
  }
  const missing = [];
  for (const id of idsInJs) {
    if (runtimeDynamicIds.has(id)) continue;
    if (!html.includes(`id="${id}"`)) missing.push(id);
  }
  assert.deepEqual(missing, [], `Missing DOM IDs in dist/app.html: ${missing.join(", ")}`);
});

/* ==================== 2. CORE UNIT TESTS ==================== */

test("safeFilePath blocks traversal and absolute escapes", () => {
  const dir = makeTempDir("ls-safe-");
  try {
    fs.writeFileSync(path.join(dir, "main.tex"), "hi");
    const ok = safeFilePath(dir, "main.tex");
    assert.equal(ok, path.resolve(dir, "main.tex"));
    assert.throws(() => safeFilePath(dir, "../outside.tex"));
    assert.throws(() => safeFilePath(dir, "/etc/passwd"));
    assert.throws(() => safeFilePath(dir, "C:/Windows/System32/cmd.exe"));
    assert.throws(() => safeFilePath(dir, "a\0b.tex"));
  } finally {
    rmSafe(dir);
  }
});

test("safeFilePath blocks symlink escaping project directory when symlinks are permitted", (t) => {
  const outer = makeTempDir("ls-outer-");
  const proj = makeTempDir("ls-proj-");
  try {
    const secret = path.join(outer, "secret.tex");
    fs.writeFileSync(secret, "secret");
    const link = path.join(proj, "escape.tex");
    try {
      fs.symlinkSync(secret, link);
    } catch {
      t.skip("Symlink creation not permitted on this OS/user");
      return;
    }
    assert.throws(() => safeFilePath(proj, "escape.tex"), /Symlink escapes/);
  } finally {
    rmSafe(outer);
    rmSafe(proj);
  }
});

test("resolvePaperTarget resolves .tex file path to parent dir + activeFile", () => {
  const dir = makeTempDir("ls-target-");
  try {
    const tex = path.join(dir, "paper.tex");
    fs.writeFileSync(tex, "\\documentclass{article}");
    const rFile = resolvePaperTarget(tex);
    assert.equal(rFile.paperDir, path.resolve(dir));
    assert.equal(rFile.activeFile, "paper.tex");

    const rDir = resolvePaperTarget(dir, "intro.tex");
    assert.equal(rDir.paperDir, path.resolve(dir));
    assert.equal(rDir.activeFile, "intro.tex");
  } finally {
    rmSafe(dir);
  }
});

test("listProjectFiles includes example_ files and discovers symbols + macros", () => {
  const dir = makeTempDir("ls-files-");
  try {
    fs.writeFileSync(
      path.join(dir, "main.tex"),
      [
        "% !TEX program = xelatex",
        "\\documentclass{article}",
        "\\newcommand{\\myvec}[1]{\\mathbf{#1}}",
        "\\DeclareMathOperator{\\argmin}{arg\\,min}",
        "\\begin{document}",
        "\\section{Intro}",
        "\\label{sec:intro}",
        "\\input{example_notes}",
        "\\bibliography{refs}",
        "\\end{document}",
      ].join("\n")
    );
    fs.writeFileSync(path.join(dir, "example_notes.tex"), "\\subsection{Details}\\label{sub:det}\n");
    fs.writeFileSync(
      path.join(dir, "refs.bib"),
      "@article{vaswani2017,\n  title={Attention Is All You Need},\n  author={Vaswani, Ashish and Shazeer, Noam},\n  year={2017}\n}\n"
    );
    const files = listProjectFiles(dir);
    assert.ok(files.includes("main.tex"));
    assert.ok(files.includes("example_notes.tex"), "example_notes.tex must not be filtered out");
    assert.ok(files.includes("refs.bib"));
    assert.equal(detectMainFile(dir, files), "main.tex");
    assert.equal(detectTexEngine(dir, "main.tex"), "xelatex");

    const outline = extractOutline(fs.readFileSync(path.join(dir, "main.tex"), "utf-8"));
    assert.equal(outline[0].title, "Intro");

    const syms = collectProjectSymbols(dir, files);
    assert.equal(syms.bibKeys[0].key, "vaswani2017");
    assert.ok(syms.labels.some((l) => l.label === "sec:intro"));
    assert.ok(syms.labels.some((l) => l.label === "sub:det"));
    assert.equal(syms.macros["\\myvec"], "\\mathbf{#1}");
    assert.equal(syms.macros["\\argmin"], "\\operatorname{arg\\,min}");
  } finally {
    rmSafe(dir);
  }
});

test("parseDiagnostics parses LaTeX, BibTeX, and Biber messages", () => {
  const log = [
    "./sections/a.tex:12: Undefined control sequence.",
    "l.12 \\bogus",
    "Overfull \\hbox (8.5pt too wide) in paragraph at lines 20--22",
    "LaTeX Warning: Reference `eq:missing' on page 1 undefined on input line 33.",
  ].join("\n");
  const bibOut = [
    "WARN - The entry 'old2020' has characters which cannot be encoded",
    "ERROR - BibTeX subsystem: error line 4",
    "Warning--empty journal in smith2021",
    "I couldn't open database file missing.bib",
  ].join("\n");
  const diags = parseDiagnostics(log, "/tmp/paper", "main.tex", bibOut);
  assert.ok(diags.some((d) => d.severity === "error" && d.file === "sections/a.tex" && d.line === 12));
  assert.ok(diags.some((d) => d.message.includes("Overfull")));
  assert.ok(diags.some((d) => d.message.includes("[biber]") && d.severity === "warning"));
  assert.ok(diags.some((d) => d.message.includes("[biber]") && d.severity === "error"));
  assert.ok(diags.some((d) => d.message.includes("[bibtex]") && d.severity === "warning"));
  assert.ok(diags.some((d) => d.message.includes("[bibtex]") && d.severity === "error"));
});

test("cleanAuxFiles deletes aux artifacts and preserves sources, PDF, and SyncTeX", () => {
  const dir = makeTempDir("ls-clean-");
  try {
    fs.mkdirSync(path.join(dir, "sections"));
    for (const f of ["main.tex", "refs.bib", "main.pdf", "main.synctex.gz", "main.aux", "main.log", "main.out", "main.bbl", "sections/ch1.tex", "sections/ch1.aux"]) {
      fs.writeFileSync(path.join(dir, f), "data");
    }
    const res = cleanAuxFiles(dir, "main.tex");
    assert.equal(res.ok, true);
    assert.equal(res.removedCount, 5);
    assert.ok(fs.existsSync(path.join(dir, "main.tex")));
    assert.ok(fs.existsSync(path.join(dir, "refs.bib")));
    assert.ok(fs.existsSync(path.join(dir, "main.pdf")));
    assert.ok(fs.existsSync(path.join(dir, "main.synctex.gz")));
    assert.ok(fs.existsSync(path.join(dir, "sections/ch1.tex")));
    assert.equal(fs.existsSync(path.join(dir, "main.aux")), false);
    assert.equal(fs.existsSync(path.join(dir, "sections/ch1.aux")), false);
  } finally {
    rmSafe(dir);
  }
});

test("parseSynctexLayout preserves hbox fallback on lines without leaf content nodes", () => {
  const dir = makeTempDir("ls-stex-");
  try {
    const pdfPath = path.join(dir, "main.pdf");
    fs.writeFileSync(pdfPath, "%PDF");
    const synctexContent = [
      "SyncTeX Version:1",
      `Input:1:${path.join(dir, "main.tex")}`,
      "Magnification:1000",
      "Unit:1",
      "X Offset:0",
      "Y Offset:0",
      "Content:",
      "{1",
      "(1,10:1000,2000:50000,10000,0",
      "g1,20:1000,4000",
      ")",
      "}",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "main.synctex"), synctexContent, "utf-8");
    const parsed = parseSynctexLayout(pdfPath);
    assert.ok(parsed);
    const key = Array.from(parsed.boxesByFileKey.keys())[0];
    const lineMap = parsed.boxesByFileKey.get(key);
    assert.ok(lineMap.has(10), "Line 10 hbox fallback should be preserved");
    assert.ok(lineMap.has(20), "Line 20 leaf box should exist");
  } finally {
    rmSafe(dir);
  }
});

test("latex_lint handles math envs, verbatim envs, bib quotes, and undefined refs", () => {
  const okDoc = [
    "\\begin{cases} x & x \\in [0, 1) \\\\ y & y \\ge 0 \\end{cases}",
    "\\begin{Verbatim} {unclosed inside verbatim \\end{Verbatim}",
    "\\label{eq:a} \\ref{eq:a}",
  ].join("\n");
  assert.equal(lintLatexDocument(okDoc, { activeFile: "main.tex" }).length, 0);

  const badDoc = "\\begin{equation}\n  x = {1 + 2\n\\end{align}\n\\ref{eq:nope}\n\\cite{missing2025}";
  const diags = lintLatexDocument(badDoc, {
    activeFile: "main.tex",
    labels: [{ label: "eq:a" }],
    bibKeys: [{ key: "known2020" }],
  });
  assert.ok(diags.some((d) => d.message.includes("Mismatched \\end{align}")));
  assert.ok(diags.some((d) => d.message.includes("Unclosed brace")));
  assert.ok(diags.some((d) => d.message.includes("Undefined label 'eq:nope'")));
  assert.ok(diags.some((d) => d.message.includes("Undefined citation 'missing2025'")));

  const okBib = '@misc{k, note = "contains } brace safely"}';
  assert.equal(checkBibBraces(okBib).length, 0);
});

test("math_preview extracts macros, supports multiline inline math, ignores comments", () => {
  const doc = [
    "\\newcommand{\\RR}{\\mathbb{R}}",
    "% $\\alpha + \\beta$ commented math",
    "Inline $a +",
    "b = c$ done.",
  ].join("\n");
  const macros = extractMacros(doc);
  assert.equal(macros["\\RR"], "\\mathbb{R}");
  const commentPos = doc.indexOf("\\alpha") + 1;
  assert.equal(findEnclosingMath(doc, commentPos), null);
  const inlinePos = doc.indexOf("b = c") + 1;
  const hit = findEnclosingMath(doc, inlinePos);
  assert.ok(hit && hit.tex.includes("a +") && hit.displayMode === false);
});

/* ==================== 3. ISOLATED ZERO-NODE_MODULES STDIO E2E ==================== */

class McpStdioClient {
  constructor(cwd, serverScript, dataDir) {
    this.proc = spawn(process.execPath, [serverScript, `--data-dir=${dataDir}`], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buf = "";
    this.proc.stdout.on("data", (chunk) => {
      this.buf += chunk.toString("utf-8");
      while (true) {
        const nl = this.buf.indexOf("\n");
        if (nl === -1) break;
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      }
    });
  }
  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }
  close() {
    this.proc.kill();
  }
}

test("isolated zero-node_modules MCP server full lifecycle + optional real pdflatex & SyncTeX E2E", async () => {
  const pkgDir = makeTempDir("ls-pkg-");
  const dataDir = makeTempDir("ls-data-");
  const paperDir = makeTempDir("ls-paper-");
  const copy = (rel) => {
    const src = path.join(ROOT, rel);
    const dst = path.join(pkgDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
  };

  let client;
  try {
    for (const rel of ["dist", "assets", "skills", "plugin.json", "mcp_config.json", "README.md", "LICENSE"]) {
      copy(rel);
    }
    assert.equal(fs.existsSync(path.join(pkgDir, "node_modules")), false);

    const mainTex = path.join(paperDir, "main.tex");
    fs.writeFileSync(
      mainTex,
      [
        "\\documentclass{article}",
        "\\newcommand{\\myE}{\\mathbb{E}}",
        "\\begin{document}",
        "\\section{Hello World}\\label{sec:hello}",
        "Testing SyncTeX and math: $E = mc^2$.",
        "\\end{document}",
      ].join("\n")
    );

    client = new McpStdioClient(pkgDir, path.join(pkgDir, "dist", "server.mjs"), dataDir);
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-harness", version: "1.0.0" },
    });
    assert.equal(init.serverInfo.version, "3.5.0");
    client.notify("notifications/initialized");

    const toolsRes = await client.request("tools/list");
    assert.equal(toolsRes.tools.length, 14);
    const openTool = toolsRes.tools.find((t) => t.name === "open_latex_studio");
    assert.equal(openTool._meta?.["com.google.antigravity/ui"]?.entrypoints?.[0]?.hideFloatingComposer, true);

    const resList = await client.request("resources/list");
    assert.equal(resList.resources[0].mimeType, "text/html;profile=mcp-app");
    const resRead = await client.request("resources/read", { uri: "ui://latex-studio/app.html" });
    assert.ok(resRead.contents[0].text.length > 100_000);

    const docRes = await client.request("tools/call", { name: "latex_doctor", arguments: {} });
    const hasPdflatex = Boolean(docRes.structuredContent.tools.pdflatex?.available);
    assert.equal(docRes.structuredContent.version, "3.5.0");

    // Passing a .tex file path directly resolves parent folder + activeFile
    const openRes = await client.request("tools/call", {
      name: "open_latex_studio",
      arguments: { paperDir: mainTex },
    });
    assert.equal(openRes.structuredContent.paperDir, path.resolve(paperDir));
    assert.equal(openRes.structuredContent.activeFile, "main.tex");
    assert.equal(openRes.structuredContent.macros["\\myE"], "\\mathbb{E}");
    assert.ok(openRes.structuredContent.recentDirs.includes(path.resolve(paperDir)));

    // Create + save file refreshes symbols
    await client.request("tools/call", {
      name: "ls_create_file",
      arguments: { paperDir, filename: "sections/extra.tex", content: "\\label{sec:extra}\n" },
    });
    const saveRes = await client.request("tools/call", {
      name: "ls_save_file",
      arguments: { paperDir, filename: "sections/extra.tex", content: "\\label{sec:extra2}\n\\newcommand{\\foo}{bar}\n" },
    });
    assert.ok(saveRes.structuredContent.labels.some((l) => l.label === "sec:extra2"));
    assert.equal(saveRes.structuredContent.macros["\\foo"], "bar");

    // Save prefs & verify persistence on state reload
    const prefsRes = await client.request("tools/call", {
      name: "ls_save_prefs",
      arguments: {
        enginePref: "xelatex",
        autoCompileOnSave: true,
        paperDim: true,
        splitRatio: 0.6,
        livePreview: true,
        liveDelayMs: 800,
      },
    });
    assert.equal(prefsRes.structuredContent.prefs.enginePref, "xelatex");
    assert.equal(prefsRes.structuredContent.prefs.autoCompileOnSave, true);
    assert.equal(prefsRes.structuredContent.prefs.livePreview, true);
    assert.equal(prefsRes.structuredContent.prefs.liveDelayMs, 800);
    const pollRes = await client.request("tools/call", {
      name: "ls_poll_status",
      arguments: { paperDir, mainFile: "main.tex", activeFile: "main.tex" },
    });
    assert.equal(pollRes.structuredContent.ok, true);

    if (hasPdflatex) {
      const fastRes = await client.request("tools/call", {
        name: "ls_compile",
        arguments: { paperDir, mainFile: "main.tex", engine: "pdflatex", fast: true },
      });
      assert.equal(fastRes.structuredContent.success, true, fastRes.structuredContent.logTail);
      assert.equal(fastRes.structuredContent.fast, true);
      assert.equal(fastRes.structuredContent.passes, 1);

      const compRes = await client.request("tools/call", {
        name: "latex_compile",
        arguments: { paperDir, mainFile: "main.tex", engine: "pdflatex" },
      });
      assert.equal(compRes.structuredContent.success, true, compRes.structuredContent.logTail);
      assert.equal(compRes.structuredContent.pdfExists, true);
      assert.equal(compRes.structuredContent.synctexExists, true);

      const chunkRes = await client.request("tools/call", {
        name: "ls_get_pdf_chunk",
        arguments: { paperDir, mainFile: "main.tex", chunkIndex: 0 },
      });
      assert.equal(chunkRes.structuredContent.ok, true);
      assert.ok(chunkRes.structuredContent.totalBytes > 500);

      const fwdRes = await client.request("tools/call", {
        name: "ls_synctex_forward",
        arguments: { paperDir, mainFile: "main.tex", activeFile: "main.tex", line: 5, column: 1 },
      });
      assert.equal(fwdRes.structuredContent.ok, true);
      const box = fwdRes.structuredContent.boxes[0];
      const revRes = await client.request("tools/call", {
        name: "ls_synctex_reverse",
        arguments: { paperDir, mainFile: "main.tex", page: box.page, x: box.h + 4, y: box.v - 2 },
      });
      assert.equal(revRes.structuredContent.ok, true);
      assert.equal(revRes.structuredContent.relFile, "main.tex");

      const cleanRes = await client.request("tools/call", {
        name: "ls_clean_aux",
        arguments: { paperDir, mainFile: "main.tex" },
      });
      assert.equal(cleanRes.structuredContent.ok, true);
      assert.ok(cleanRes.structuredContent.removedCount >= 1);
      assert.ok(fs.existsSync(path.join(paperDir, "main.pdf")), "PDF must survive clean_aux");
    }
  } finally {
    if (client) client.close();
    rmSafe(pkgDir);
    rmSafe(dataDir);
    rmSafe(paperDir);
  }
});
