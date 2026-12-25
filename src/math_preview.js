import katex from "katex";
import { StateField, StateEffect } from "@codemirror/state";
import { showTooltip } from "@codemirror/view";

export const toggleMathPreviewEffect = StateEffect.define();

const DISPLAY_ENV_WRAP = {
  equation: null,
  "equation*": null,
  align: "aligned",
  "align*": "aligned",
  gather: "gathered",
  "gather*": "gathered",
  multline: "gathered",
  "multline*": "gathered",
  flalign: "aligned",
  "flalign*": "aligned",
  eqnarray: "aligned",
  "eqnarray*": "aligned",
};

function isEscaped(str, idx) {
  let c = 0;
  for (let i = idx - 1; i >= 0 && str[i] === "\\"; i--) c++;
  return c % 2 === 1;
}

let lastMacroDoc = null;
let lastMacroMap = {};

export function extractMacros(docText) {
  if (docText === lastMacroDoc) return lastMacroMap;
  const macros = {};
  const sample = String(docText || "").slice(0, 24000).replace(/(^|[^\\])%.*/gm, "$1");
  // 0-arg \newcommand{\foo}{bar}
  const re0 = /\\(?:re|provide)?newcommand\*?\{\s*(\\[a-zA-Z]+)\s*\}\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  let m;
  while ((m = re0.exec(sample)) !== null) {
    macros[m[1]] = m[2];
  }
  // 1-arg \newcommand{\foo}[1]{bar}
  const re1 = /\\(?:re|provide)?newcommand\*?\{\s*(\\[a-zA-Z]+)\s*\}\[1\]\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  while ((m = re1.exec(sample)) !== null) {
    macros[m[1]] = m[2];
  }
  // \DeclareMathOperator{\foo}{bar}
  const reOp = /\\DeclareMathOperator\*?\{\s*(\\[a-zA-Z]+)\s*\}\{([^}]+)\}/g;
  while ((m = reOp.exec(sample)) !== null) {
    macros[m[1]] = `\\operatorname{${m[2]}}`;
  }
  lastMacroDoc = docText;
  lastMacroMap = macros;
  return macros;
}

function isInsideLineComment(docText, pos) {
  const lineStart = docText.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  const lineBefore = docText.slice(lineStart, pos);
  for (let i = 0; i < lineBefore.length; i++) {
    if (lineBefore[i] === "%" && !isEscaped(lineBefore, i)) return true;
  }
  return false;
}

function sanitizeMathBody(body, envName) {
  let tex = body.replace(/\\label\{[^}]*\}/g, "").trim();
  const wrap = envName ? DISPLAY_ENV_WRAP[envName] : null;
  if (wrap) {
    tex = `\\begin{${wrap}}\n${tex}\n\\end{${wrap}}`;
  }
  return tex;
}

export function findEnclosingMath(docText, pos) {
  if (isInsideLineComment(docText, pos)) return null;

  // Search a bounded window around cursor for snappy performance
  const WIN = 2400;
  const winStart = Math.max(0, pos - WIN);
  const winEnd = Math.min(docText.length, pos + WIN);
  const slice = docText.slice(winStart, winEnd);
  const rel = pos - winStart;

  // 1. Display math environments
  const envRe = /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|flalign\*?|eqnarray\*?)\}([\s\S]*?)\\end\{\1\}/g;
  let m;
  while ((m = envRe.exec(slice)) !== null) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (rel >= start && rel <= end) {
      return {
        from: winStart + start,
        to: winStart + end,
        displayMode: true,
        tex: sanitizeMathBody(m[2], m[1]),
      };
    }
  }

  // 2. \[ ... \]
  const brkRe = /\\\[([\s\S]*?)\\\]/g;
  while ((m = brkRe.exec(slice)) !== null) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (rel >= start && rel <= end) {
      return {
        from: winStart + start,
        to: winStart + end,
        displayMode: true,
        tex: sanitizeMathBody(m[1], null),
      };
    }
  }

  // 3. $$ ... $$
  const ddRe = /\$\$([\s\S]*?)\$\$/g;
  while ((m = ddRe.exec(slice)) !== null) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (rel >= start && rel <= end && !isEscaped(slice, start)) {
      return {
        from: winStart + start,
        to: winStart + end,
        displayMode: true,
        tex: sanitizeMathBody(m[1], null),
      };
    }
  }

  // 4. \( ... \)
  const parRe = /\\\(([\s\S]*?)\\\)/g;
  while ((m = parRe.exec(slice)) !== null) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (rel >= start && rel <= end) {
      return {
        from: winStart + start,
        to: winStart + end,
        displayMode: false,
        tex: sanitizeMathBody(m[1], null),
      };
    }
  }

  // 5. Inline $ ... $ within the same paragraph (no blank line inside)
  let paraStart = pos;
  while (paraStart > 0) {
    const prevNl = docText.lastIndexOf("\n", paraStart - 1);
    if (prevNl === -1) {
      paraStart = 0;
      break;
    }
    const lineBefore = docText.slice(prevNl + 1, paraStart);
    if (paraStart < pos && lineBefore.trim() === "") {
      paraStart = prevNl + 1;
      break;
    }
    if (pos - prevNl > 480) {
      paraStart = prevNl + 1;
      break;
    }
    paraStart = prevNl;
  }
  let paraEnd = pos;
  while (paraEnd < docText.length) {
    const nextNl = docText.indexOf("\n", paraEnd);
    if (nextNl === -1) {
      paraEnd = docText.length;
      break;
    }
    if (nextNl - pos > 480) {
      paraEnd = nextNl;
      break;
    }
    const afterNl = docText.indexOf("\n", nextNl + 1);
    const nextLine = docText.slice(nextNl + 1, afterNl === -1 ? docText.length : afterNl);
    if (nextLine.trim() === "") {
      paraEnd = nextNl;
      break;
    }
    paraEnd = nextNl + 1;
  }

  const para = docText.slice(paraStart, paraEnd);
  const relPara = pos - paraStart;
  let i = 0;
  while (i < para.length) {
    if (para[i] === "%" && !isEscaped(para, i)) {
      const nl = para.indexOf("\n", i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (para[i] === "$" && !isEscaped(para, i) && para[i + 1] !== "$") {
      let j = i + 1;
      while (j < para.length) {
        if (para[j] === "%" && !isEscaped(para, j)) {
          const nl = para.indexOf("\n", j);
          if (nl === -1) {
            j = para.length;
            break;
          }
          j = nl + 1;
          continue;
        }
        if (para[j] === "$" && !isEscaped(para, j) && para[j + 1] !== "$") break;
        j++;
      }
      if (j < para.length && relPara >= i && relPara <= j + 1) {
        const inner = para.slice(i + 1, j).replace(/(^|[^\\])%.*/gm, "$1").trim();
        if (inner) {
          return {
            from: paraStart + i,
            to: paraStart + j + 1,
            displayMode: false,
            tex: inner,
          };
        }
      }
      i = j + 1;
      continue;
    }
    i++;
  }

  return null;
}

function buildTooltip(state, isEnabled, projectMacros) {
  if (!isEnabled) return null;
  const head = state.selection.main.head;
  const docText = state.doc.toString();
  const math = findEnclosingMath(docText, head);
  if (!math || !math.tex) return null;

  return {
    pos: math.from,
    above: true,
    strictSide: false,
    arrow: false,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-math-preview";
      try {
        const localMacros = extractMacros(docText);
        const macros = projectMacros ? { ...projectMacros, ...localMacros } : localMacros;
        dom.innerHTML = katex.renderToString(math.tex, {
          displayMode: math.displayMode,
          throwOnError: false,
          trust: false,
          strict: "ignore",
          macros,
        });
      } catch (err) {
        dom.classList.add("is-error");
        dom.textContent = err?.message || "Invalid math expression";
      }
      return { dom };
    },
  };
}

export function createMathPreviewExtension(isEnabledFn, getProjectMacrosFn) {
  return StateField.define({
    create(state) {
      return buildTooltip(state, isEnabledFn(), getProjectMacrosFn?.());
    },
    update(val, tr) {
      const toggled = tr.effects.some((e) => e.is(toggleMathPreviewEffect));
      if (!tr.docChanged && !tr.selection && !toggled) return val;
      return buildTooltip(tr.state, isEnabledFn(), getProjectMacrosFn?.());
    },
    provide: (f) => showTooltip.from(f),
  });
}
