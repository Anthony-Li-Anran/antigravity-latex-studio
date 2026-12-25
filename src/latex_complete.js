import { autocompletion, snippetCompletion } from "@codemirror/autocomplete";

const ENVIRONMENTS = [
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
  "cases",
  "pmatrix",
  "bmatrix",
  "vmatrix",
  "matrix",
  "array",
  "figure",
  "figure*",
  "table",
  "table*",
  "tabular",
  "itemize",
  "enumerate",
  "description",
  "abstract",
  "theorem",
  "lemma",
  "proposition",
  "corollary",
  "proof",
  "definition",
  "assumption",
  "remark",
  "algorithm",
  "algorithmic",
  "minipage",
  "tikzpicture",
  "verbatim",
  "quote",
  "center",
];

// Curated academic LaTeX commands: [label, detail, snippetTemplate]
// Use ${} placeholders via CodeMirror snippetCompletion
const COMMANDS = [
  // Sectioning & structure
  ["\\section", "Section heading", "\\section{${title}}"],
  ["\\section*", "Unnumbered section", "\\section*{${title}}"],
  ["\\subsection", "Subsection heading", "\\subsection{${title}}"],
  ["\\subsubsection", "Subsubsection heading", "\\subsubsection{${title}}"],
  ["\\paragraph", "Run-in paragraph", "\\paragraph{${title}}"],
  ["\\appendix", "Start appendix", "\\appendix"],
  ["\\input", "Include .tex file", "\\input{${file}}"],
  ["\\include", "Include chapter file", "\\include{${file}}"],
  ["\\tableofcontents", "Table of contents", "\\tableofcontents"],
  ["\\maketitle", "Render title block", "\\maketitle"],
  ["\\bibliography", "BibTeX file", "\\bibliography{${references}}"],
  ["\\bibliographystyle", "BibTeX style", "\\bibliographystyle{${plain}}"],
  ["\\usepackage", "Load package", "\\usepackage{${pkg}}"],
  ["\\newcommand", "Define macro", "\\newcommand{\\${cmd}}{${body}}"],
  ["\\renewcommand", "Redefine macro", "\\renewcommand{\\${cmd}}{${body}}"],
  ["\\DeclareMathOperator", "Define math operator", "\\DeclareMathOperator{\\${op}}{${name}}"],

  // Environments
  ["\\begin", "Begin environment", "\\begin{${env}}\n  ${}\n\\end{${env}}"],
  ["\\end", "End environment", "\\end{${env}}"],

  // Citations & references
  ["\\cite", "Citation", "\\cite{${key}}"],
  ["\\citep", "Parenthetical citation", "\\citep{${key}}"],
  ["\\citet", "Textual citation", "\\citet{${key}}"],
  ["\\autocite", "BibLaTeX auto cite", "\\autocite{${key}}"],
  ["\\parencite", "BibLaTeX paren cite", "\\parencite{${key}}"],
  ["\\textcite", "BibLaTeX text cite", "\\textcite{${key}}"],
  ["\\ref", "Cross-reference", "\\ref{${label}}"],
  ["\\eqref", "Equation reference", "\\eqref{${eq:}}"],
  ["\\cref", "Cleveref", "\\cref{${label}}"],
  ["\\Cref", "Capitalized cleveref", "\\Cref{${label}}"],
  ["\\autoref", "Auto reference", "\\autoref{${label}}"],
  ["\\pageref", "Page reference", "\\pageref{${label}}"],
  ["\\label", "Define label", "\\label{${label}}"],
  ["\\footnote", "Footnote", "\\footnote{${text}}"],
  ["\\href", "Hyperlink", "\\href{${url}}{${text}}"],
  ["\\url", "URL text", "\\url{${url}}"],

  // Text formatting
  ["\\textbf", "Bold text", "\\textbf{${text}}"],
  ["\\textit", "Italic text", "\\textit{${text}}"],
  ["\\emph", "Emphasized text", "\\emph{${text}}"],
  ["\\texttt", "Monospace text", "\\texttt{${code}}"],
  ["\\textsc", "Small caps", "\\textsc{${text}}"],
  ["\\textrm", "Roman text", "\\textrm{${text}}"],
  ["\\underline", "Underline", "\\underline{${text}}"],
  ["\\textcolor", "Colored text", "\\textcolor{${color}}{${text}}"],
  ["\\text", "Text in math mode", "\\text{${text}}"],

  // Figures & tables
  ["\\includegraphics", "Insert image", "\\includegraphics[width=${\\linewidth}]{${path}}"],
  ["\\caption", "Float caption", "\\caption{${caption}}"],
  ["\\centering", "Center contents", "\\centering"],
  ["\\toprule", "Booktabs top rule", "\\toprule"],
  ["\\midrule", "Booktabs mid rule", "\\midrule"],
  ["\\bottomrule", "Booktabs bottom rule", "\\bottomrule"],
  ["\\cmidrule", "Booktabs partial rule", "\\cmidrule(lr){${1-2}}"],
  ["\\multicolumn", "Span table columns", "\\multicolumn{${2}}{${c}}{${text}}"],
  ["\\multirow", "Span table rows", "\\multirow{${2}}{*}{${text}}"],
  ["\\item", "List item", "\\item ${}"],
  ["\\FloatBarrier", "Flush floats", "\\FloatBarrier"],

  // Math structures & delimiters
  ["\\frac", "Fraction", "\\frac{${num}}{${den}}"],
  ["\\dfrac", "Display fraction", "\\dfrac{${num}}{${den}}"],
  ["\\tfrac", "Text fraction", "\\tfrac{${num}}{${den}}"],
  ["\\sqrt", "Square root", "\\sqrt{${x}}"],
  ["\\sum", "Summation", "\\sum_{${i=1}}^{${n}}"],
  ["\\prod", "Product", "\\prod_{${i=1}}^{${n}}"],
  ["\\int", "Integral", "\\int_{${a}}^{${b}}"],
  ["\\lim", "Limit", "\\lim_{${x \\to 0}}"],
  ["\\argmin", "Argmin", "\\arg\\min_{${x}}"],
  ["\\argmax", "Argmax", "\\arg\\max_{${x}}"],
  ["\\mathbb", "Blackboard bold", "\\mathbb{${R}}"],
  ["\\mathcal", "Calligraphic", "\\mathcal{${L}}"],
  ["\\mathbf", "Math bold", "\\mathbf{${x}}"],
  ["\\boldsymbol", "Bold symbol", "\\boldsymbol{${\\theta}}"],
  ["\\mathrm", "Math roman", "\\mathrm{${d}}"],
  ["\\operatorname", "Custom operator", "\\operatorname{${op}}"],
  ["\\left", "Left auto delimiter", "\\left${(} ${} \\right${)}"],
  ["\\right", "Right auto delimiter", "\\right${)}"],
  ["\\binom", "Binomial coefficient", "\\binom{${n}}{${k}}"],
  ["\\log", "Logarithm", "\\log"],
  ["\\exp", "Exponential", "\\exp"],
  ["\\sin", "Sine", "\\sin"],
  ["\\cos", "Cosine", "\\cos"],
  ["\\max", "Maximum", "\\max"],
  ["\\min", "Minimum", "\\min"],
  ["\\sup", "Supremum", "\\sup"],
  ["\\inf", "Infimum", "\\inf"],
  ["\\norm", "Norm", "\\|${x}\\|"],
  ["\\abs", "Absolute value", "|${x}|"],
  ["\\tag", "Equation tag", "\\tag{${label}}"],
  ["\\notag", "Suppress eq number", "\\notag"],
  ["\\nonumber", "Suppress eq number", "\\nonumber"],
  ["\\quad", "Quad space", "\\quad"],
  ["\\qquad", "Double quad space", "\\qquad"],

  // Accents
  ["\\hat", "Hat accent", "\\hat{${x}}"],
  ["\\widehat", "Wide hat", "\\widehat{${x}}"],
  ["\\bar", "Bar accent", "\\bar{${x}}"],
  ["\\overline", "Overline", "\\overline{${x}}"],
  ["\\tilde", "Tilde accent", "\\tilde{${x}}"],
  ["\\widetilde", "Wide tilde", "\\widetilde{${x}}"],
  ["\\vec", "Vector arrow", "\\vec{${x}}"],
  ["\\dot", "Dot derivative", "\\dot{${x}}"],
  ["\\ddot", "Double dot", "\\ddot{${x}}"],

  // Greek letters
  ["\\alpha", "α", "\\alpha"],
  ["\\beta", "β", "\\beta"],
  ["\\gamma", "γ", "\\gamma"],
  ["\\Gamma", "Γ", "\\Gamma"],
  ["\\delta", "δ", "\\delta"],
  ["\\Delta", "Δ", "\\Delta"],
  ["\\epsilon", "ϵ", "\\epsilon"],
  ["\\varepsilon", "ε", "\\varepsilon"],
  ["\\zeta", "ζ", "\\zeta"],
  ["\\eta", "η", "\\eta"],
  ["\\theta", "θ", "\\theta"],
  ["\\Theta", "Θ", "\\Theta"],
  ["\\kappa", "κ", "\\kappa"],
  ["\\lambda", "λ", "\\lambda"],
  ["\\Lambda", "Λ", "\\Lambda"],
  ["\\mu", "μ", "\\mu"],
  ["\\nu", "ν", "\\nu"],
  ["\\xi", "ξ", "\\xi"],
  ["\\pi", "π", "\\pi"],
  ["\\Pi", "Π", "\\Pi"],
  ["\\rho", "ρ", "\\rho"],
  ["\\sigma", "σ", "\\sigma"],
  ["\\Sigma", "Σ", "\\Sigma"],
  ["\\tau", "τ", "\\tau"],
  ["\\phi", "ϕ", "\\phi"],
  ["\\varphi", "φ", "\\varphi"],
  ["\\Phi", "Φ", "\\Phi"],
  ["\\chi", "χ", "\\chi"],
  ["\\psi", "ψ", "\\psi"],
  ["\\Psi", "Ψ", "\\Psi"],
  ["\\omega", "ω", "\\omega"],
  ["\\Omega", "Ω", "\\Omega"],

  // Relations, operators & arrows
  ["\\in", "∈", "\\in"],
  ["\\notin", "∉", "\\notin"],
  ["\\subset", "⊂", "\\subset"],
  ["\\subseteq", "⊆", "\\subseteq"],
  ["\\cup", "∪", "\\cup"],
  ["\\cap", "∩", "\\cap"],
  ["\\forall", "∀", "\\forall"],
  ["\\exists", "∃", "\\exists"],
  ["\\leq", "≤", "\\leq"],
  ["\\geq", "≥", "\\geq"],
  ["\\neq", "≠", "\\neq"],
  ["\\approx", "≈", "\\approx"],
  ["\\equiv", "≡", "\\equiv"],
  ["\\sim", "∼", "\\sim"],
  ["\\propto", "∝", "\\propto"],
  ["\\infty", "∞", "\\infty"],
  ["\\partial", "∂", "\\partial"],
  ["\\nabla", "∇", "\\nabla"],
  ["\\cdot", "⋅", "\\cdot"],
  ["\\cdots", "⋯", "\\cdots"],
  ["\\ldots", "…", "\\ldots"],
  ["\\vdots", "⋮", "\\vdots"],
  ["\\ddots", "⋱", "\\ddots"],
  ["\\times", "×", "\\times"],
  ["\\otimes", "⊗", "\\otimes"],
  ["\\oplus", "⊕", "\\oplus"],
  ["\\pm", "±", "\\pm"],
  ["\\to", "→", "\\to"],
  ["\\rightarrow", "→", "\\rightarrow"],
  ["\\leftarrow", "←", "\\leftarrow"],
  ["\\Rightarrow", "⇒", "\\Rightarrow"],
  ["\\leftrightarrow", "↔", "\\leftrightarrow"],
  ["\\mapsto", "↦", "\\mapsto"],
  ["\\top", "⊤ (transpose)", "\\top"],
  ["\\perp", "⊥", "\\perp"],
];

const COMMAND_OPTIONS = COMMANDS.map(([label, detail, tmpl]) =>
  snippetCompletion(tmpl, { label, detail, type: "keyword" })
);
const BUILTIN_CMD_SET = new Set(COMMANDS.map(([label]) => label));

function scanLiveLabels(docText, activeFile) {
  const seen = new Set();
  const list = [];
  const lines = String(docText || "").split(/\r?\n/);
  const re = /\\label\{([^}]+)\}/g;
  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i].replace(/(^|[^\\])%.*/, "$1");
    let m;
    while ((m = re.exec(clean)) !== null) {
      const lbl = m[1].trim();
      if (lbl && !seen.has(lbl)) {
        seen.add(lbl);
        list.push({ label: lbl, file: activeFile || "", line: i + 1 });
      }
    }
  }
  return list;
}

export function createLatexCompletionExtension(getContext) {
  const source = (ctx) => {
    const {
      activeFile = "",
      bibKeys = [],
      labels = [],
      files = [],
      macros = {},
      docText = "",
    } = getContext() || {};
    if (activeFile.toLowerCase().endsWith(".bib")) return null;

    const before = ctx.state.sliceDoc(Math.max(0, ctx.pos - 120), ctx.pos);

    // 1. \cite{key1, key2...}
    const citeM = before.match(/\\(?:cite|citep|citet|citeauthor|citeyear|autocite|parencite|textcite|footcite|cites)\*?(?:\[[^\]]*\])*\{([^}]*)$/);
    if (citeM) {
      const part = citeM[1];
      const commaIdx = part.lastIndexOf(",");
      const prefix = (commaIdx >= 0 ? part.slice(commaIdx + 1) : part).trimStart();
      const from = ctx.pos - prefix.length;
      if (!bibKeys.length) return null;
      return {
        from,
        options: bibKeys.map((b) => ({
          label: b.key,
          detail: [b.author, b.year].filter(Boolean).join(" · "),
          info: b.title || undefined,
          type: "variable",
        })),
        validFor: /^[\w:.-]*$/,
      };
    }

    // 2. \ref{...}, \eqref{...}, \cref{...}, \nameref{...}
    const refM = before.match(/\\(?:ref|eqref|cref|Cref|autoref|pageref|nameref)\{([^}]*)$/);
    if (refM) {
      const prefix = refM[1].trimStart();
      const from = ctx.pos - prefix.length;
      const merged = new Map();
      for (const l of labels) {
        if (l.label) merged.set(l.label, l);
      }
      for (const l of scanLiveLabels(docText, activeFile)) {
        if (!merged.has(l.label)) merged.set(l.label, l);
      }
      if (merged.size === 0) return null;
      return {
        from,
        options: Array.from(merged.values()).map((l) => ({
          label: l.label,
          detail: l.file ? `${l.file}:${l.line}` : `L${l.line}`,
          type: "variable",
        })),
        validFor: /^[\w:.-]*$/,
      };
    }

    // 3. \input{...}, \include{...}, \subfile{...} -> project .tex files
    const texFileM = before.match(/\\(?:input|include|subfile)\{([^}]*)$/);
    if (texFileM && files.length) {
      const prefix = texFileM[1].trimStart();
      const from = ctx.pos - prefix.length;
      const texFiles = files.filter((f) => f.toLowerCase().endsWith(".tex") && f !== activeFile);
      if (texFiles.length) {
        return {
          from,
          options: texFiles.map((f) => ({
            label: f.replace(/\.tex$/i, ""),
            detail: f,
            type: "text",
          })),
          validFor: /^[\w/.-]*$/,
        };
      }
    }

    // 4. \bibliography{...}, \addbibresource{...} -> project .bib files
    const bibFileM = before.match(/\\(?:bibliography|addbibresource)(?:\[[^\]]*\])?\{([^}]*)$/);
    if (bibFileM && files.length) {
      const part = bibFileM[1];
      const commaIdx = part.lastIndexOf(",");
      const prefix = (commaIdx >= 0 ? part.slice(commaIdx + 1) : part).trimStart();
      const from = ctx.pos - prefix.length;
      const isAddBib = bibFileM[0].startsWith("\\addbibresource");
      const bibFiles = files.filter((f) => f.toLowerCase().endsWith(".bib"));
      if (bibFiles.length) {
        return {
          from,
          options: bibFiles.map((f) => ({
            label: isAddBib ? f : f.replace(/\.bib$/i, ""),
            detail: f,
            type: "text",
          })),
          validFor: /^[\w/.-]*$/,
        };
      }
    }

    // 5. \begin{env} or \end{env}
    const envM = before.match(/\\(begin|end)\{([a-zA-Z*]*)$/);
    if (envM) {
      const isBegin = envM[1] === "begin";
      const from = ctx.pos - envM[2].length;
      const after = ctx.state.sliceDoc(ctx.pos, Math.min(ctx.state.doc.length, ctx.pos + 24));
      const hasClosingBrace = after.startsWith("}");
      return {
        from,
        options: ENVIRONMENTS.map((env) => {
          if (isBegin && !hasClosingBrace) {
            return snippetCompletion(`${env}}\n  \${}\n\\end{${env}}`, {
              label: env,
              detail: "environment",
              type: "type",
            });
          }
          return {
            label: env,
            detail: isBegin ? "environment" : "close env",
            type: "type",
          };
        }),
        validFor: /^[a-zA-Z*]*$/,
      };
    }

    // 6. General LaTeX command starting with "\" (built-ins + custom project macros)
    const cmdM = ctx.matchBefore(/\\[a-zA-Z*]*$/);
    if (cmdM && (cmdM.from < cmdM.to || ctx.explicit || cmdM.text === "\\")) {
      const macroEntries = Object.entries(macros || {})
        .filter(([name]) => name.startsWith("\\") && !BUILTIN_CMD_SET.has(name))
        .map(([name, body]) => ({
          label: name,
          detail: String(body || "macro").slice(0, 40),
          type: "function",
        }));
      return {
        from: cmdM.from,
        options: macroEntries.length ? [...macroEntries, ...COMMAND_OPTIONS] : COMMAND_OPTIONS,
        validFor: /^\\[a-zA-Z*]*$/,
      };
    }

    return null;
  };

  return autocompletion({
    override: [source],
    activateOnTyping: true,
    maxRenderedOptions: 24,
    icons: false,
  });
}
