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

function extractMacros(docText) {
  const macros = {};
  const sample = docText.slice(0, 24000);
  // 0-arg \newcommand{\foo}{bar}
  const re0 = /\\(?:re)?newcommand\*?\{\s*(\\[a-zA-Z]+)\s*\}\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  let m;
  while ((m = re0.exec(sample)) !== null) {
    macros[m[1]] = m[2];
  }
  // 1-arg \newcommand{\foo}[1]{bar}
  const re1 = /\\(?:re)?newcommand\*?\{\s*(\\[a-zA-Z]+)\s*\}\[1\]\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  while ((m = re1.exec(sample)) !== null) {
    macros[m[1]] = m[2];
  }
  // \DeclareMathOperator{\foo}{bar}
  const reOp = /\\DeclareMathOperator\*?\{\s*(\\[a-zA-Z]+)\s*\}\{([^}]+)\}/g;
  while ((m = reOp.exec(sample)) !== null) {
    macros[m[1]] = `\\operatorname{${m[2]}}`;
  }
  return macros;
}

function sanitizeMathBody(body, envName) {
  let tex = body.replace(/\\label\{[^}]*\}/g, "").trim();
  const wrap = envName ? DISPLAY_ENV_WRAP[envName] : null;
  if (wrap) {
    tex = `\\begin{${wrap}}\n${tex}\n\\end{${wrap}}`;
  }
  return tex;
}

function findEnclosingMath(docText, pos) {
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

  // 5. Inline $ ... $ on same paragraph (no blank line inside)
  const lineStart = docText.lastIndexOf("\n", pos - 1) + 1;
  let lineEnd = docText.indexOf("\n", pos);
  if (lineEnd === -1) lineEnd = docText.length;
  const line = docText.slice(lineStart, lineEnd);
  const relLine = pos - lineStart;

  let i = 0;
  while (i < line.length) {
    if (line[i] === "%" && !isEscaped(line, i)) break;
    if (line[i] === "$" && !isEscaped(line, i) && line[i + 1] !== "$") {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "$" && !isEscaped(line, j) && line[j + 1] !== "$") break;
        j++;
      }
      if (j < line.length && relLine >= i && relLine <= j + 1) {
        const inner = line.slice(i + 1, j).trim();
        if (inner) {
          return {
            from: lineStart + i,
            to: lineStart + j + 1,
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

function buildTooltip(state, isEnabled) {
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
        const macros = extractMacros(docText);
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

export function createMathPreviewExtension(isEnabledFn) {
  return StateField.define({
    create(state) {
      return buildTooltip(state, isEnabledFn());
    },
    update(val, tr) {
      const toggled = tr.effects.some((e) => e.is(toggleMathPreviewEffect));
      if (!tr.docChanged && !tr.selection && !toggled) return val;
      return buildTooltip(tr.state, isEnabledFn());
    },
    provide: (f) => showTooltip.from(f),
  });
}
