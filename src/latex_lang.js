import { StreamLanguage, HighlightStyle } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

const ENV_CMDS = new Set([
  "documentclass",
  "usepackage",
  "begin",
  "end",
  "part",
  "chapter",
  "section",
  "subsection",
  "subsubsection",
  "paragraph",
  "subparagraph",
  "newcommand",
  "renewcommand",
  "providecommand",
  "DeclareMathOperator",
  "title",
  "author",
  "date",
  "maketitle",
  "input",
  "include",
  "subfile",
  "bibliography",
  "addbibresource",
  "bibliographystyle",
]);

const CITE_CMDS = new Set([
  "cite",
  "citep",
  "citet",
  "citeauthor",
  "citeyear",
  "autocite",
  "parencite",
  "textcite",
  "ref",
  "eqref",
  "cref",
  "Cref",
  "pageref",
  "label",
]);

export const latexLanguage = StreamLanguage.define({
  startState() {
    return { inMath: false, mathDelim: "", expectArgKind: null, inArgBrace: false };
  },
  token(stream, state) {
    // Comments (work both outside and inside math mode without breaking math state)
    if (stream.match(/^%.*/)) {
      return "comment";
    }

    // Inside math mode
    if (state.inMath) {
      if (state.mathDelim === "$$" && stream.match("$$")) {
        state.inMath = false;
        state.mathDelim = "";
        return "number";
      }
      if (state.mathDelim === "$" && stream.match("$")) {
        state.inMath = false;
        state.mathDelim = "";
        return "number";
      }
      if (state.mathDelim === "\\[" && stream.match("\\]")) {
        state.inMath = false;
        state.mathDelim = "";
        return "number";
      }
      if (state.mathDelim === "\\(" && stream.match("\\)")) {
        state.inMath = false;
        state.mathDelim = "";
        return "number";
      }
      if (stream.match(/^\\./)) {
        return "number";
      }
      if (stream.match(/^[^%$\\]+/)) {
        return "number";
      }
      stream.next();
      return "number";
    }

    // Highlight immediate {arg} for \begin{...}, \end{...}, \cite{...}, \ref{...}
    if (state.inArgBrace) {
      if (stream.match("}")) {
        state.inArgBrace = false;
        state.expectArgKind = null;
        return "bracket";
      }
      if (stream.match(/^[^}]+/)) {
        return state.expectArgKind === "cite" ? "string" : "typeName";
      }
      stream.next();
      return null;
    }

    if (state.expectArgKind) {
      if (stream.match("{")) {
        state.inArgBrace = true;
        return "bracket";
      }
      if (!stream.eatSpace()) {
        state.expectArgKind = null;
      }
    }

    // Start math mode
    if (stream.match("$$")) {
      state.inMath = true;
      state.mathDelim = "$$";
      return "number";
    }
    if (stream.match("$")) {
      state.inMath = true;
      state.mathDelim = "$";
      return "number";
    }
    if (stream.match("\\[")) {
      state.inMath = true;
      state.mathDelim = "\\[";
      return "number";
    }
    if (stream.match("\\(")) {
      state.inMath = true;
      state.mathDelim = "\\(";
      return "number";
    }

    // Backslash commands
    if (stream.match(/^\\[a-zA-Z@]+\*?/)) {
      const cmd = stream.current().slice(1).replace(/\*$/, "");
      if (cmd === "begin" || cmd === "end") {
        state.expectArgKind = "env";
        return "typeName";
      }
      if (CITE_CMDS.has(cmd)) {
        state.expectArgKind = "cite";
        return "keyword";
      }
      if (ENV_CMDS.has(cmd)) {
        return "typeName";
      }
      return "keyword";
    }
    if (stream.match(/^\\./)) {
      return "keyword";
    }

    // Brackets & braces
    if (stream.match(/^[{}[\]]/)) {
      return "bracket";
    }

    if (stream.eatSpace()) return null;
    stream.match(/^[^%$\\{}[\]\s]+/) || stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: "%" },
  },
});

export const bibtexLanguage = StreamLanguage.define({
  startState() {
    return { afterEntryBrace: false, afterEq: false };
  },
  token(stream, state) {
    if (stream.sol() && stream.match(/^\s*%.*/)) {
      return "comment";
    }
    if (stream.match(/^@[a-zA-Z]+/)) {
      state.afterEntryBrace = true;
      return "typeName";
    }
    if (state.afterEntryBrace) {
      if (stream.match("{")) {
        return "bracket";
      }
      if (stream.match(/^[^,}\s]+/)) {
        state.afterEntryBrace = false;
        return "string";
      }
    }
    if (stream.match("=")) {
      state.afterEq = true;
      return "bracket";
    }
    if (stream.match(/^[{}[\],]/)) {
      return "bracket";
    }
    if (stream.match(/^"[^"]*"/)) {
      return "string";
    }
    if (!state.afterEq && stream.sol()) {
      stream.eatSpace();
      if (stream.match(/^[a-zA-Z_-]+(?=\s*=)/)) {
        return "propertyName";
      }
    }
    if (stream.match(/^[a-zA-Z_-]+(?=\s*=)/)) {
      return "propertyName";
    }
    if (stream.eatSpace()) return null;
    if (state.afterEq && stream.match(/^[^,}\]]+/)) {
      state.afterEq = false;
      return null;
    }
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: "%" },
  },
});

export const latexHighlightStyle = HighlightStyle.define([
  { tag: t.comment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.keyword, color: "var(--syn-cmd)" },
  { tag: t.typeName, color: "var(--syn-env)", fontWeight: "500" },
  { tag: t.number, color: "var(--syn-math)" },
  { tag: t.bracket, color: "var(--syn-brace)" },
  { tag: t.string, color: "var(--syn-cite)" },
  { tag: t.propertyName, color: "var(--syn-bibkey)", fontWeight: "500" },
]);
