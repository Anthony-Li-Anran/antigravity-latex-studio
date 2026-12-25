import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const execFileAsync = promisify(execFile);
const layoutCache = new Map();

export function resolveSynctexPath(pdfPath) {
  const absPdf = path.resolve(pdfPath);
  const dir = path.dirname(absPdf);
  const stem = path.basename(absPdf, path.extname(absPdf));
  const gzPath = path.join(dir, `${stem}.synctex.gz`);
  if (fs.existsSync(gzPath)) return gzPath;
  const plainPath = path.join(dir, `${stem}.synctex`);
  if (fs.existsSync(plainPath)) return plainPath;
  return null;
}

function normalizePath(rawPath, baseDir) {
  const clean = String(rawPath || "").trim().replace(/^"+|"+$/g, "");
  const abs = path.isAbsolute(clean) ? path.resolve(clean) : path.resolve(baseDir, clean);
  return abs.normalize("NFC");
}

function pathKey(p) {
  const norm = path.resolve(p).normalize("NFC");
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p).normalize("NFC");
  } catch {
    return path.resolve(p).normalize("NFC");
  }
}

const OPEN_HBOX_RE = /^\((\d+),(\d+):(-?\d+),(-?\d+):(-?\d+),(-?\d+),(-?\d+)/;
const LEAF_NODE_RE = /^[gkx$hv](\d+),(\d+):(-?\d+),(-?\d+)/;

function addBox(map, seen, key, line, box) {
  let lineMap = map.get(key);
  if (!lineMap) {
    lineMap = new Map();
    map.set(key, lineMap);
  }
  let lineSeen = seen.get(key);
  if (!lineSeen) {
    lineSeen = new Map();
    seen.set(key, lineSeen);
  }
  let arr = lineMap.get(line);
  if (!arr) {
    arr = [];
    lineMap.set(line, arr);
  }
  let s = lineSeen.get(line);
  if (!s) {
    s = new Set();
    lineSeen.set(line, s);
  }
  const sig = `${box.page}:${Math.round(box.h)}:${Math.round(box.v)}:${Math.round(box.w)}`;
  if (s.has(sig)) return;
  s.add(sig);
  arr.push(box);
}

export function parseSynctexLayout(pdfPath) {
  const synctexPath = resolveSynctexPath(pdfPath);
  if (!synctexPath) return null;

  let stat;
  try {
    stat = fs.statSync(synctexPath);
  } catch {
    return null;
  }

  const cached = layoutCache.get(synctexPath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached;
  }

  const pdfDir = path.dirname(path.resolve(pdfPath));
  try {
    const buf = fs.readFileSync(synctexPath);
    const raw = synctexPath.endsWith(".gz")
      ? zlib.gunzipSync(buf).toString("utf8")
      : buf.toString("utf8");

    let mag = 1000;
    let unit = 1;
    let xOff = 0;
    let yOff = 0;
    let factor = (1 / 65536) * (72 / 72.27);
    let page = 0;

    const tagToFile = new Map();
    const tagToKey = new Map();
    const hboxStack = [];
    const contentBoxes = new Map();
    const contentSeen = new Map();
    const fallbackBoxes = new Map();
    const fallbackSeen = new Map();
    const pageBoxes = new Map();

    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l) continue;
      const c = l[0];

      if (c === "I" && l.startsWith("Input:")) {
        const idx2 = l.indexOf(":", 6);
        if (idx2 > 6) {
          const tag = l.slice(6, idx2);
          const norm = normalizePath(l.slice(idx2 + 1), pdfDir);
          tagToFile.set(tag, norm);
          tagToKey.set(tag, pathKey(norm));
        }
        continue;
      }
      if (c === "M" && l.startsWith("Magnification:")) {
        mag = parseFloat(l.slice(14)) || 1000;
        continue;
      }
      if (c === "U" && l.startsWith("Unit:")) {
        unit = parseFloat(l.slice(5)) || 1;
        continue;
      }
      if (c === "X" && l.startsWith("X Offset:")) {
        xOff = parseFloat(l.slice(9)) || 0;
        continue;
      }
      if (c === "Y" && l.startsWith("Y Offset:")) {
        yOff = parseFloat(l.slice(9)) || 0;
        continue;
      }
      if (c === "C" && l.startsWith("Content:")) {
        factor = ((unit * mag) / (1000 * 65536)) * (72 / 72.27);
        continue;
      }
      if (c === "{") {
        page = parseInt(l.slice(1), 10) || 0;
        hboxStack.length = 0;
        continue;
      }
      if (c === "}") {
        page = 0;
        hboxStack.length = 0;
        continue;
      }
      if (page <= 0) continue;

      if (c === "(") {
        const m = OPEN_HBOX_RE.exec(l);
        if (m) {
          const h = (parseInt(m[3], 10) + xOff) * factor;
          const v = (parseInt(m[4], 10) + yOff) * factor;
          const w = Math.max(0, parseInt(m[5], 10) * factor);
          const H = Math.max(0, parseInt(m[6], 10) * factor);
          const D = Math.max(0, parseInt(m[7], 10) * factor);
          hboxStack.push({ h, v, w, H, D });
          const file = tagToFile.get(m[1]);
          const key = tagToKey.get(m[1]);
          const line = parseInt(m[2], 10);
          if (file && key && line > 0 && w > 0) {
            const box = { page, h, v, w, H: Math.max(H, 10), D, file, line };
            addBox(fallbackBoxes, fallbackSeen, key, line, box);
            let pArr = pageBoxes.get(page);
            if (!pArr) {
              pArr = [];
              pageBoxes.set(page, pArr);
            }
            pArr.push(box);
          }
        } else {
          hboxStack.push(null);
        }
        continue;
      }
      if (c === ")") {
        hboxStack.pop();
        continue;
      }
      if (c === "g" || c === "k" || c === "x" || c === "$" || c === "h" || c === "v") {
        const m = LEAF_NODE_RE.exec(l);
        if (!m) continue;
        const file = tagToFile.get(m[1]);
        const key = tagToKey.get(m[1]);
        const line = parseInt(m[2], 10);
        if (!file || !key || line <= 0) continue;
        const h = (parseInt(m[3], 10) + xOff) * factor;
        const v = (parseInt(m[4], 10) + yOff) * factor;
        const parent = hboxStack.length > 0 ? hboxStack[hboxStack.length - 1] : null;
        const w = parent ? Math.max(8, parent.w) : 40;
        const H = parent ? Math.max(10, parent.H) : 11;
        const D = parent ? parent.D : 2;
        const box = {
          page,
          h: parent ? parent.h : h,
          v: parent ? parent.v : v,
          w,
          H,
          D,
          file,
          line,
        };
        addBox(contentBoxes, contentSeen, key, line, box);
        let pArr = pageBoxes.get(page);
        if (!pArr) {
          pArr = [];
          pageBoxes.set(page, pArr);
        }
        pArr.push(box);
      }
    }

    // Prefer content leaf boxes per line; keep hbox fallback entries on lines without leaf nodes
    const merged = new Map(fallbackBoxes);
    for (const [k, contentLineMap] of contentBoxes.entries()) {
      const target = merged.get(k) ? new Map(merged.get(k)) : new Map();
      for (const [ln, boxes] of contentLineMap.entries()) {
        target.set(ln, boxes);
      }
      merged.set(k, target);
    }

    const parsed = {
      mtimeMs: stat.mtimeMs,
      tagToFile,
      boxesByFileKey: merged,
      pageBoxes,
    };
    layoutCache.set(synctexPath, parsed);
    if (layoutCache.size > 8) {
      const oldestKey = layoutCache.keys().next().value;
      layoutCache.delete(oldestKey);
    }
    return parsed;
  } catch {
    return null;
  }
}

function fallbackForwardLookup(absPdf, absTex, line) {
  const parsed = parseSynctexLayout(absPdf);
  if (!parsed) return null;

  const targetKeys = [pathKey(absTex), pathKey(safeRealpath(absTex))];
  let lineMap = null;
  for (const k of targetKeys) {
    if (parsed.boxesByFileKey.has(k)) {
      lineMap = parsed.boxesByFileKey.get(k);
      break;
    }
  }
  if (!lineMap) {
    const base = path.basename(absTex).toLowerCase();
    for (const [k, m] of parsed.boxesByFileKey.entries()) {
      if (path.basename(k).toLowerCase() === base) {
        lineMap = m;
        break;
      }
    }
  }
  if (!lineMap) return null;

  const targetLine = Math.max(1, Math.round(line));
  let hit = lineMap.get(targetLine);
  if (!hit || hit.length === 0) {
    for (let delta = 1; delta <= 6; delta++) {
      const plus = lineMap.get(targetLine + delta);
      if (plus && plus.length > 0) {
        hit = plus;
        break;
      }
      const minus = lineMap.get(targetLine - delta);
      if (minus && minus.length > 0) {
        hit = minus;
        break;
      }
    }
  }
  if (!hit || hit.length === 0) return null;

  const boxes = hit.slice(0, 12).map((b) => ({
    page: b.page,
    x: b.h,
    y: b.v,
    h: b.h,
    v: b.v,
    w: b.w,
    height: b.H,
  }));
  return { ok: true, page: boxes[0].page, boxes };
}

function fallbackReverseLookup(absPdf, page, x, y) {
  const parsed = parseSynctexLayout(absPdf);
  if (!parsed) return null;
  const list = parsed.pageBoxes.get(Math.max(1, Math.round(page)));
  if (!list || list.length === 0) return null;

  let best = null;
  let bestScore = Infinity;
  for (const b of list) {
    const top = b.v - b.H;
    const bottom = b.v + b.D;
    const left = b.h;
    const right = b.h + b.w;
    const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
    const dx = x < left ? left - x : x > right ? x - right : 0;
    const score = dy * 4 + dx + (b.w < 600 ? 0 : 12);
    if (score < bestScore) {
      bestScore = score;
      best = b;
    }
  }
  if (!best) return null;
  return { ok: true, file: best.file, line: best.line };
}

export async function synctexForward(pdfPath, texFile, line, column = 1, synctexBin = "synctex") {
  const absPdf = path.resolve(pdfPath);
  const absTex = path.resolve(texFile);
  if (!fs.existsSync(absPdf)) {
    return { ok: false, error: `PDF not found: ${absPdf}` };
  }
  if (!resolveSynctexPath(absPdf)) {
    return { ok: false, error: "SyncTeX file (.synctex.gz) not found. Recompile to generate it." };
  }

  if (synctexBin) {
    try {
      const { stdout } = await execFileAsync(
        synctexBin,
        ["view", "-i", `${Math.max(1, Math.round(line))}:${Math.max(1, Math.round(column || 1))}:${absTex}`, "-o", absPdf],
        { timeout: 6000, maxBuffer: 4 * 1024 * 1024 }
      );
      const boxes = [];
      const blocks = stdout.split(/^Output:/m).slice(1);
      for (const block of blocks) {
        const pageM = /^Page:(\d+)$/m.exec(block);
        const xM = /^x:([-\d.]+)$/m.exec(block);
        const yM = /^y:([-\d.]+)$/m.exec(block);
        const hM = /^h:([-\d.]+)$/m.exec(block);
        const vM = /^v:([-\d.]+)$/m.exec(block);
        const wM = /^W:([-\d.]+)$/m.exec(block);
        const htM = /^H:([-\d.]+)$/m.exec(block);
        if (pageM && hM && vM && wM && htM) {
          boxes.push({
            page: parseInt(pageM[1], 10),
            x: xM ? parseFloat(xM[1]) : parseFloat(hM[1]),
            y: yM ? parseFloat(yM[1]) : parseFloat(vM[1]),
            h: parseFloat(hM[1]),
            v: parseFloat(vM[1]),
            w: parseFloat(wM[1]),
            height: parseFloat(htM[1]),
          });
        }
      }
      if (boxes.length > 0) {
        return { ok: true, page: boxes[0].page, boxes: boxes.slice(0, 12) };
      }
    } catch {
      // fall through to pure-Node parser
    }
  }

  const fb = fallbackForwardLookup(absPdf, absTex, line);
  if (fb) return fb;
  return { ok: false, error: "No forward SyncTeX mapping found for this line." };
}

export async function synctexReverse(pdfPath, page, x, y, synctexBin = "synctex") {
  const absPdf = path.resolve(pdfPath);
  if (!fs.existsSync(absPdf)) {
    return { ok: false, error: `PDF not found: ${absPdf}` };
  }
  if (!resolveSynctexPath(absPdf)) {
    return { ok: false, error: "SyncTeX file (.synctex.gz) not found. Recompile to generate it." };
  }

  if (synctexBin) {
    try {
      const { stdout } = await execFileAsync(
        synctexBin,
        ["edit", "-o", `${Math.max(1, Math.round(page))}:${Number(x).toFixed(2)}:${Number(y).toFixed(2)}:${absPdf}`],
        { timeout: 6000, maxBuffer: 4 * 1024 * 1024 }
      );
      const inputMatch = /^Input:(.+)$/m.exec(stdout);
      const lineMatch = /^Line:(\d+)$/m.exec(stdout);
      const colMatch = /^Column:(-?\d+)$/m.exec(stdout);
      if (inputMatch && lineMatch) {
        const file = normalizePath(inputMatch[1], path.dirname(absPdf));
        const line = parseInt(lineMatch[1], 10);
        const column = colMatch ? parseInt(colMatch[1], 10) : -1;
        return {
          ok: true,
          file,
          line: line > 0 ? line : 1,
          column: column >= 0 ? column : undefined,
        };
      }
    } catch {
      // fall through to pure-Node parser
    }
  }

  const fb = fallbackReverseLookup(absPdf, page, Number(x), Number(y));
  if (fb) return fb;
  return { ok: false, error: "No reverse SyncTeX mapping found at this position." };
}
