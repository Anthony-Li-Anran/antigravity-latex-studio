import { linter } from "@codemirror/lint";

const VERBATIM_ENVS = new Set([
  "verbatim",
  "verbatim*",
  "Verbatim",
  "BVerbatim",
  "LVerbatim",
  "alltt",
  "lstlisting",
  "minted",
  "comment",
  "filecontents",
  "filecontents*",
  "luacode",
  "luacode*",
]);
const MATH_ENVS = new Set([
  "equation",
  "equation*",
  "align",
  "align*",
  "aligned",
  "gather",
  "gather*",
  "gathered",
  "multline",
  "multline*",
  "flalign",
  "flalign*",
  "eqnarray",
  "eqnarray*",
  "cases",
  "dcases",
  "rcases",
  "split",
  "subequations",
  "pmatrix",
  "bmatrix",
  "Bmatrix",
  "vmatrix",
  "Vmatrix",
  "matrix",
  "smallmatrix",
  "array",
  "math",
  "displaymath",
]);

function isEscaped(str, idx) {
  let backslashes = 0;
  for (let i = idx - 1; i >= 0 && str[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

function stripLineComment(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "%" && !isEscaped(line, i)) {
      return line.slice(0, i);
    }
  }
  return line;
}

function maskVerbSpans(text) {
  // Replace \verb|...| contents with spaces preserving offsets
  return text.replace(/\\verb\*?(.)([\s\S]*?)\1/g, (m) => " ".repeat(m.length));
}

export function checkBibBraces(docText) {
  const diags = [];
  const stack = [];
  const len = docText.length;
  let inQuotes = false;
  for (let i = 0; i < len; i++) {
    const ch = docText[i];
    if (ch === "%" && !inQuotes && (i === 0 || docText[i - 1] === "\n")) {
      while (i < len && docText[i] !== "\n") i++;
      continue;
    }
    if (ch === "\\" && i + 1 < len) {
      i++;
      continue;
    }
    if (ch === '"' && stack.length <= 1) {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === "{") stack.push(i);
    else if (ch === "}") {
      if (stack.length === 0) {
        diags.push({ from: i, to: i + 1, severity: "error", message: "Unmatched closing brace '}'" });
      } else {
        stack.pop();
      }
    }
  }
  for (const pos of stack.slice(0, 5)) {
    diags.push({ from: pos, to: pos + 1, severity: "error", message: "Unclosed brace '{'" });
  }
  return diags;
}

export function lintLatexDocument(docText, ctx) {
  const { activeFile = "", bibKeys = [], labels = [] } = ctx || {};
  if (activeFile.toLowerCase().endsWith(".bib")) {
    return checkBibBraces(docText);
  }
  if (!activeFile.toLowerCase().endsWith(".tex") && !activeFile.toLowerCase().endsWith(".sty")) {
    return [];
  }

  const diags = [];
  const pushDiag = (from, to, severity, message) => {
    if (diags.length >= 80) return;
    const safeFrom = Math.max(0, Math.min(docText.length, from));
    const safeTo = Math.max(safeFrom, Math.min(docText.length, Math.max(to, safeFrom + 1)));
    diags.push({ from: safeFrom, to: safeTo, severity, message });
  };

  // Pre-build comment-stripped text with identical character offsets
  const lines = docText.split("\n");
  const cleanLines = lines.map((l) => {
    const stripped = stripLineComment(l);
    const masked = maskVerbSpans(stripped);
    return masked + " ".repeat(Math.max(0, l.length - masked.length));
  });
  const text = cleanLines.join("\n");

  const envStack = [];
  const braceStack = [];
  const parenStack = [];
  const bracketStack = [];
  let inVerbatim = null;
  let mathMode = null; // null | { kind: "$"|"$$"|"\\["|"\\(" , pos, leftCount }
  const docLabels = new Map(); // label -> first pos
  const refUsages = [];
  const citeUsages = [];

  const n = text.length;
  let i = 0;

  while (i < n) {
    const ch = text[i];

    // If inside verbatim/lstlisting/minted, only look for matching \end{env}
    if (inVerbatim) {
      if (ch === "\\" && text.startsWith(`\\end{${inVerbatim}}`, i)) {
        const endLen = `\\end{${inVerbatim}}`.length;
        inVerbatim = null;
        if (envStack.length && envStack[envStack.length - 1].name === inVerbatim) {
          envStack.pop();
        } else {
          envStack.pop();
        }
        i += endLen;
        continue;
      }
      i++;
      continue;
    }

    // Blank line inside inline $...$ signals likely unclosed dollar
    if (ch === "\n" && mathMode && mathMode.kind === "$") {
      let j = i + 1;
      while (j < n && (text[j] === " " || text[j] === "\t" || text[j] === "\r")) j++;
      if (j < n && text[j] === "\n") {
        pushDiag(mathMode.pos, mathMode.pos + 1, "error", "Unclosed inline math delimiter '$'");
        mathMode = null;
      }
    }

    // Backslash commands
    if (ch === "\\") {
      // Escaped delimiters / display math delimiters
      if (i + 1 < n) {
        const nxt = text[i + 1];
        if (nxt === "[") {
          if (mathMode) {
            pushDiag(i, i + 2, "warning", "Nested display math delimiter '\\['");
          } else {
            mathMode = { kind: "\\[", pos: i, leftCount: 0 };
          }
          i += 2;
          continue;
        }
        if (nxt === "]") {
          if (mathMode && mathMode.kind === "\\[") {
            if (mathMode.leftCount !== 0) {
              pushDiag(mathMode.pos, i + 2, "warning", `Unbalanced \\left / \\right inside \\[...\\]`);
            }
            mathMode = null;
          } else {
            pushDiag(i, i + 2, "error", "Stray closing display math '\\]'");
          }
          i += 2;
          continue;
        }
        if (nxt === "(") {
          if (!mathMode) {
            mathMode = { kind: "\\(", pos: i, leftCount: 0 };
          }
          i += 2;
          continue;
        }
        if (nxt === ")") {
          if (mathMode && mathMode.kind === "\\(") {
            if (mathMode.leftCount !== 0) {
              pushDiag(mathMode.pos, i + 2, "warning", `Unbalanced \\left / \\right inside \\(...\\)`);
            }
            mathMode = null;
          } else {
            pushDiag(i, i + 2, "error", "Stray closing inline math '\\)'");
          }
          i += 2;
          continue;
        }
        if ("{}[]()%$&#_~\\".includes(nxt)) {
          i += 2;
          continue;
        }
      }

      // Named control sequence
      const cmdM = text.slice(i + 1, i + 40).match(/^([a-zA-Z@]+\*?)/);
      if (cmdM) {
        const cmd = cmdM[1];
        const cmdEnd = i + 1 + cmd.length;

        if (cmd === "left") {
          if (mathMode) mathMode.leftCount++;
          else if (envStack.length && MATH_ENVS.has(envStack[envStack.length - 1].name)) {
            envStack[envStack.length - 1].leftCount++;
          }
          // Skip delimiter token following \left (e.g. (, [, \{, .)
          i = cmdEnd;
          while (i < n && text[i] === " ") i++;
          if (text[i] === "\\" && i + 1 < n) i += 2;
          else if (i < n && "()[]|.".includes(text[i])) i += 1;
          continue;
        }
        if (cmd === "right") {
          if (mathMode) mathMode.leftCount--;
          else if (envStack.length && MATH_ENVS.has(envStack[envStack.length - 1].name)) {
            envStack[envStack.length - 1].leftCount--;
          }
          i = cmdEnd;
          while (i < n && text[i] === " ") i++;
          if (text[i] === "\\" && i + 1 < n) i += 2;
          else if (i < n && "()[]|.".includes(text[i])) i += 1;
          continue;
        }

        if (cmd === "begin" || cmd === "end") {
          const argM = text.slice(cmdEnd, cmdEnd + 64).match(/^\s*\{([^}\n]+)\}/);
          if (argM) {
            const envName = argM[1].trim();
            const fullEnd = cmdEnd + argM[0].length;
            if (cmd === "begin") {
              envStack.push({ name: envName, pos: i, end: fullEnd, leftCount: 0 });
              if (VERBATIM_ENVS.has(envName)) {
                inVerbatim = envName;
              }
            } else {
              if (envStack.length === 0) {
                pushDiag(i, fullEnd, "error", `Stray \\end{${envName}} with no matching \\begin`);
              } else {
                const top = envStack[envStack.length - 1];
                if (top.name === envName) {
                  if (MATH_ENVS.has(envName) && top.leftCount !== 0) {
                    pushDiag(top.pos, fullEnd, "warning", `Unbalanced \\left / \\right in ${envName}`);
                  }
                  envStack.pop();
                } else {
                  const foundIdx = envStack.map((e) => e.name).lastIndexOf(envName);
                  if (foundIdx >= 0) {
                    const unclosed = envStack.pop();
                    pushDiag(
                      unclosed.pos,
                      unclosed.end,
                      "error",
                      `Unclosed \\begin{${unclosed.name}} before \\end{${envName}}`
                    );
                    envStack.splice(foundIdx);
                  } else {
                    pushDiag(i, fullEnd, "error", `Mismatched \\end{${envName}} (expected \\end{${top.name}})`);
                  }
                }
              }
            }
            i = fullEnd;
            continue;
          }
        }

        if (cmd === "label") {
          const argM = text.slice(cmdEnd, cmdEnd + 120).match(/^\s*\{([^}\n]+)\}/);
          if (argM) {
            const lbl = argM[1].trim();
            const fullEnd = cmdEnd + argM[0].length;
            if (docLabels.has(lbl)) {
              pushDiag(i, fullEnd, "warning", `Duplicate \\label{${lbl}}`);
            } else {
              docLabels.set(lbl, i);
            }
            i = fullEnd;
            continue;
          }
        }

        if (cmd === "ref" || cmd === "eqref" || cmd === "cref" || cmd === "Cref" || cmd === "autoref") {
          const argM = text.slice(cmdEnd, cmdEnd + 160).match(/^\s*\{([^}\n]+)\}/);
          if (argM) {
            const rawKeys = argM[1].split(",").map((k) => k.trim()).filter(Boolean);
            for (const k of rawKeys) {
              refUsages.push({ key: k, from: i, to: cmdEnd + argM[0].length });
            }
            i = cmdEnd + argM[0].length;
            continue;
          }
        }

        if (/^(?:cite|citep|citet|citeauthor|citeyear|autocite|parencite|textcite|footcite|cites)\*?$/.test(cmd)) {
          const argM = text.slice(cmdEnd, cmdEnd + 240).match(/^(?:\[[^\]]*\])*\s*\{([^}\n]+)\}/);
          if (argM) {
            const rawKeys = argM[1].split(",").map((k) => k.trim()).filter(Boolean);
            for (const k of rawKeys) {
              citeUsages.push({ key: k, from: i, to: cmdEnd + argM[0].length });
            }
            i = cmdEnd + argM[0].length;
            continue;
          }
        }

        i = cmdEnd;
        continue;
      }
      i++;
      continue;
    }

    // $ / $$ math toggles
    if (ch === "$") {
      const isDouble = text[i + 1] === "$";
      if (isDouble) {
        if (mathMode && mathMode.kind === "$$") {
          if (mathMode.leftCount !== 0) {
            pushDiag(mathMode.pos, i + 2, "warning", "Unbalanced \\left / \\right inside $$...$$");
          }
          mathMode = null;
        } else if (!mathMode) {
          mathMode = { kind: "$$", pos: i, leftCount: 0 };
        }
        i += 2;
        continue;
      } else {
        if (mathMode && mathMode.kind === "$") {
          if (mathMode.leftCount !== 0) {
            pushDiag(mathMode.pos, i + 1, "warning", "Unbalanced \\left / \\right inside $...$");
          }
          mathMode = null;
        } else if (!mathMode) {
          mathMode = { kind: "$", pos: i, leftCount: 0 };
        }
        i++;
        continue;
      }
    }

    // Braces (ALWAYS checked everywhere)
    if (ch === "{") {
      braceStack.push(i);
      i++;
      continue;
    }
    if (ch === "}") {
      if (braceStack.length === 0) {
        pushDiag(i, i + 1, "error", "Unmatched closing brace '}'");
      } else {
        braceStack.pop();
      }
      i++;
      continue;
    }

    // Check () and [] only outside math mode (to avoid false positives on [0, 1) intervals)
    const inAnyMath = Boolean(mathMode) || (envStack.length > 0 && MATH_ENVS.has(envStack[envStack.length - 1].name));
    if (!inAnyMath) {
      if (ch === "(") parenStack.push(i);
      else if (ch === ")") {
        if (parenStack.length === 0) pushDiag(i, i + 1, "warning", "Unmatched closing parenthesis ')'");
        else parenStack.pop();
      } else if (ch === "[") bracketStack.push(i);
      else if (ch === "]") {
        if (bracketStack.length === 0) pushDiag(i, i + 1, "warning", "Unmatched closing bracket ']'");
        else bracketStack.pop();
      }
    }

    i++;
  }

  // Unclosed items at EOF
  if (mathMode) {
    pushDiag(mathMode.pos, mathMode.pos + mathMode.kind.length, "error", `Unclosed math delimiter '${mathMode.kind}'`);
  }
  for (const e of envStack) {
    pushDiag(e.pos, e.end, "error", `Unclosed environment \\begin{${e.name}}`);
  }
  for (const pos of braceStack.slice(-6)) {
    pushDiag(pos, pos + 1, "error", "Unclosed brace '{'");
  }
  for (const pos of parenStack.slice(-3)) {
    pushDiag(pos, pos + 1, "warning", "Unclosed parenthesis '('");
  }
  for (const pos of bracketStack.slice(-3)) {
    pushDiag(pos, pos + 1, "warning", "Unclosed bracket '['");
  }

  // Undefined \ref check (only when project or current doc has labels)
  const knownLabels = new Set();
  for (const l of labels) if (l.label) knownLabels.add(l.label);
  for (const l of docLabels.keys()) knownLabels.add(l);
  if (knownLabels.size > 0) {
    for (const r of refUsages) {
      if (!knownLabels.has(r.key)) {
        pushDiag(r.from, r.to, "warning", `Undefined label '${r.key}'`);
      }
    }
  }

  // Undefined \cite check (only when project has .bib keys)
  if (bibKeys.length > 0) {
    const knownCites = new Set(bibKeys.map((b) => b.key));
    for (const c of citeUsages) {
      if (!knownCites.has(c.key)) {
        pushDiag(c.from, c.to, "warning", `Undefined citation '${c.key}'`);
      }
    }
  }

  return diags;
}

export function createLatexLinterExtension(getContext, onUpdate) {
  return linter(
    (view) => {
      const diags = lintLatexDocument(view.state.doc.toString(), getContext());
      if (typeof onUpdate === "function") onUpdate(diags);
      return diags;
    },
    { delay: 380 }
  );
}
