/**
 * Streaming repair for the tail block (plan §3.1 item 4).
 *
 * Only the block still being written is repaired, and only while the reply
 * streams; a finished message is never touched. `remend` closes unfinished
 * inline syntax (`**bold`, `` `code ``, `~~del`, links as text only, setext
 * underlines); the handlers below cover what it leaves alone, so a block
 * keeps the shape it will end with instead of flipping between plain text and
 * markup while it grows:
 *
 * | tail | repair |
 * |---|---|
 * | a line holding only a list marker (`-`, `1.`), a heading's `#` run, the start of a rule or emphasis run (`--`, `**`), a lone `|` or `$`, or a fence's first one or two backticks | the line is held back until it has content |
 * | a single table row (`\| a \| b`) | a delimiter row is added, so it draws as a table header |
 * | inside an open fence, a last line that is the start of the closing fence (`` `` ``) | the line is held back, so the block does not lose a line when the fence closes |
 * | a table header and half a delimiter row (`\|--`) | the delimiter is completed to the header's width |
 * | an emphasis or code marker with nothing after it (`text **`) | the marker is held back |
 * | `[label]` at the very end, not yet followed by `(` | its label, like the rest of a link in text-only mode |
 * | a lone `\` (the start of `\[`) | held back with the other lone markers |
 * | a block formula that has not closed (`$$`, `\[`), also in a quote or list | drawn as written: it is TeX |
 * | a last line that starts with `$$` or `\[` (`$$`, `$$x^2$$ is`, `> $$`), or is a lone `$` or `\` | held back until the line ends: only then is it a block formula or a paragraph; a quote or list marker in front stays |
 * | on the last line, an unclosed `\(` or `\[`, or a `$` followed by a backslash (`$\frac{a`) | the line from the opener on is held back, so the formula draws once, typeset, instead of as source first |
 *
 * KaTeX completion is off (plan D6: `$$ … $$` is a math block of its own, and
 * a single `$` is usually money), and so are `singleTilde` and
 * `comparisonOperators`, which would rewrite what the author wrote.
 */
import remend, { isWithinCodeBlock, type RemendHandler } from "remend";
import { scanInlineMath } from "./math/scan";
import { unclosedMathBlock } from "./math/tokens";

// Digits alone are held too: `1` is a paragraph, `1.` an empty item and `1. x`
// a list, so a reveal that jumps from `1` past the held `1.` would draw a
// paragraph turning into a list.
const LONE_MARKER_RE = /^[ \t]*(?:[-*+_$|\\]|[-*_]{2}|\d{1,9}[.)]?|#{1,6}|`{1,2}|~{1,2})[ \t]*$/;
const ROW_RE = /^ {0,3}\|/;
const DELIMITER_RE = /^ {0,3}\|?[ \t]*:?-*:?[ \t]*(?:\|[ \t]*:?-*:?[ \t]*)*\|?[ \t]*$/;
const DELIMITER_CELL_RE = /^:?-+:?$/;

function lastLineStart(text: string): number {
  return text.lastIndexOf("\n") + 1;
}

/** The cells of a pipe row; outer pipes optional, `\|` is not a separator. */
function rowCells(line: string): string[] {
  const body = line.trim();
  const cells: string[] = [];
  let buffer = "";
  let index = body.startsWith("|") ? 1 : 0;
  for (; index < body.length; index++) {
    const ch = body[index] ?? "";
    if (ch === "\\" && body[index + 1] === "|") {
      buffer += "\\|";
      index++;
      continue;
    }
    if (ch === "|") {
      cells.push(buffer);
      buffer = "";
      continue;
    }
    buffer += ch;
  }
  if (buffer.trim() !== "") cells.push(buffer);
  return cells;
}

function delimiterFor(width: number, typed: string[] = []): string {
  const cells: string[] = [];
  for (let column = 0; column < width; column++) {
    const cell = (typed[column] ?? "").trim();
    cells.push(DELIMITER_CELL_RE.test(cell) ? cell : "---");
  }
  return `| ${cells.join(" | ")} |`;
}

const holdLoneMarker: RemendHandler = {
  name: "bc-hold-lone-marker",
  // Before the built-ins: a lone `*` or backtick must not be "completed".
  priority: -1,
  handle(text) {
    const start = lastLineStart(text);
    const line = text.slice(start);
    if (!LONE_MARKER_RE.test(line) || isWithinCodeBlock(text, start)) return text;
    return text.slice(0, start);
  },
};

const tableHeader: RemendHandler = {
  name: "bc-table-header",
  priority: 110,
  handle(input) {
    // A row that just got its newline is still the last row.
    const text = input.endsWith("\n") && !input.endsWith("\n\n") ? input.slice(0, -1) : input;
    const start = lastLineStart(text);
    const line = text.slice(start);
    if (!ROW_RE.test(line) || isWithinCodeBlock(text, start)) return input;

    const before = start > 0 ? text.slice(0, start - 1) : "";
    const previousStart = lastLineStart(before);
    const previous = start > 0 ? before.slice(previousStart) : "";
    const twoBack = previousStart > 0 ? lastLineStart(before.slice(0, previousStart - 1)) : -1;
    const lineTwoBack = twoBack >= 0 ? before.slice(twoBack, previousStart - 1) : "";

    // A header row on its own: give it the delimiter it is about to get.
    if (!ROW_RE.test(previous)) {
      const width = rowCells(line).length;
      if (width === 0) return input;
      return `${text}\n${delimiterFor(width)}`;
    }

    // Header plus a delimiter still being typed: finish the delimiter.
    if (DELIMITER_RE.test(line) && !ROW_RE.test(lineTwoBack)) {
      const width = rowCells(previous).length;
      if (width === 0) return input;
      return `${text.slice(0, start)}${delimiterFor(width, rowCells(line))}`;
    }
    return input;
  },
};

// An emphasis or code marker that has nothing after it yet. remend completes
// `**b` but leaves `**` alone, which would show the markers for a frame.
const DANGLING_MARKER_RE = /(^|[ \t(])(?:\*{1,3}|_{1,3}|~{1,2}|`{1,2})$/;
// `[label]` at the very end may still become a link; until then, its label.
const TRAILING_LABEL_RE = /\[([^\[\]\n]{2,})\]$/;

const holdDanglingSyntax: RemendHandler = {
  name: "bc-hold-dangling-syntax",
  priority: 120,
  handle(text) {
    const start = lastLineStart(text);
    if (isWithinCodeBlock(text, text.length)) return text;
    const marker = DANGLING_MARKER_RE.exec(text.slice(start));
    if (marker !== null) return text.slice(0, start + marker.index + (marker[1] ?? "").length);
    const label = TRAILING_LABEL_RE.exec(text.slice(start));
    if (label !== null) {
      return `${text.slice(0, start + label.index)}${label[1] ?? ""}`;
    }
    return text;
  },
};

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_RUN_RE = /^ {0,3}(`+|~+)[ \t]*$/;

/** The fence still open at the end of `lines`, or null (CommonMark pairing). */
function openFence(lines: readonly string[]): { char: string; length: number; line: number } | null {
  let open: { char: string; length: number; line: number } | null = null;
  lines.forEach((line, index) => {
    if (open === null) {
      const start = FENCE_OPEN_RE.exec(line);
      if (start !== null) {
        const run = start[1] ?? "```";
        // A backtick fence's info string may not contain a backtick.
        if (run[0] === "`" && line.slice(start[0].length).includes("`")) return;
        open = { char: run[0] ?? "`", length: run.length, line: index };
      }
      return;
    }
    const close = FENCE_RUN_RE.exec(line);
    const run = close?.[1];
    if (run !== undefined && run[0] === open.char && run.length >= open.length) open = null;
  });
  return open;
}

/**
 * The closing fence arriving one character at a time is, until it is long
 * enough, a code line of backticks: drawn, then gone when the fence closes,
 * and the block shrinks by a line. Hold it back while it is still a prefix of
 * the closer.
 */
const holdPartialFenceClose: RemendHandler = {
  name: "bc-hold-partial-fence-close",
  priority: -2,
  handle(text) {
    const lines = text.split("\n");
    const last = lines[lines.length - 1] ?? "";
    const run = FENCE_RUN_RE.exec(last)?.[1];
    if (run === undefined) return text;
    const fence = openFence(lines.slice(0, -1));
    if (fence === null || run[0] !== fence.char || run.length >= fence.length) return text;
    return text.slice(0, text.length - last.length);
  },
};

/**
 * The opener of an inline formula still being written on the last line:
 * `\(` or `\[` without its closer, or a `$` right before a backslash (never a price).
 * A bare `$x` is left alone: it is usually money. Openers inside a code span
 * do not count.
 */
function openFormulaStart(line: string): number {
  const opener = /\\[([]|\$\\/g;
  for (let match = opener.exec(line); match !== null; match = opener.exec(line)) {
    const at = match.index;
    // Escaped, or inside a code span (an odd number of backticks before it).
    if (line[at - 1] === "\\" || (line.slice(0, at).match(/`/g) ?? []).length % 2 === 1) continue;
    if (scanInlineMath(line, at) === null) return at;
  }
  return -1;
}

function isBlank(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

/**
 * How many characters of `line` are quote and list markers a formula line may
 * sit behind (`> $$`, `- \[`, `1. > $`): one pass, forward. (A regular
 * expression repeating optional blanks around optional markers backtracks
 * exponentially on a line such as `-    -    -    x`.)
 */
export function containerPrefix(line: string): number {
  let taken = 0;
  for (;;) {
    let at = taken;
    while (isBlank(line[at])) at++;
    const ch = line[at];
    if (ch === ">") {
      at++;
      if (isBlank(line[at])) at++;
    } else if (ch === "-" || ch === "*" || ch === "+") {
      if (!isBlank(line[at + 1])) return taken;
      at++;
      while (isBlank(line[at])) at++;
    } else {
      let digits = 0;
      while (digits < 9 && line.charCodeAt(at + digits) >= 48 && line.charCodeAt(at + digits) <= 57) digits++;
      const end = line[at + digits];
      if (digits === 0 || (end !== "." && end !== ")") || !isBlank(line[at + digits + 1])) return taken;
      at += digits + 1;
      while (isBlank(line[at])) at++;
    }
    taken = at;
  }
}

// After the markers: a line that starts a block formula, or a lone `$` or `\` that may become one.
const FORMULA_START_RE = /^ {0,3}(?:\$\$|\\\[)/;
const LONE_FORMULA_RE = /^[ \t]*[$\\][ \t]*$/;

/** The markers in front of a formula line that is held back, or -1 if the line is not one. */
function heldFormulaLine(line: string): number {
  const prefix = containerPrefix(line);
  const rest = line.slice(prefix);
  return FORMULA_START_RE.test(rest) || LONE_FORMULA_RE.test(rest) ? prefix : -1;
}

/** A block formula that has not closed, at the top level or in a quote or list. */
function openFormula(raw: string): boolean {
  if (unclosedMathBlock(raw)) return true;
  if (!raw.includes("$$") && !raw.includes("\\[")) return false;
  if (!raw.split("\n").some((line) => FORMULA_START_RE.test(line.slice(containerPrefix(line))))) return false;
  return (raw.match(/\$\$/g) ?? []).length % 2 === 1 || raw.lastIndexOf("\\[") > raw.lastIndexOf("\\]");
}

const holdOpenFormula: RemendHandler = {
  name: "bc-hold-open-formula",
  // First: remend's link handling would take the `[` of `\[` for a link's.
  priority: -3,
  handle(text) {
    if (unclosedMathBlock(text) || isWithinCodeBlock(text, text.length)) return text;
    const start = lastLineStart(text);
    const opener = openFormulaStart(text.slice(start));
    return opener < 0 ? text : text.slice(0, start + opener);
  },
};

const OPTIONS = {
  katex: false,
  inlineKatex: false,
  linkMode: "text-only" as const,
  singleTilde: false,
  comparisonOperators: false,
  handlers: [holdPartialFenceClose, holdLoneMarker, tableHeader, holdDanglingSyntax, holdOpenFormula],
};

/**
 * The tail block as it should be drawn while it is still being written. A
 * block formula that has not closed is TeX, not Markdown: it is drawn as
 * written (remend would complete a `_` or drop the `[` of `\[`).
 */
export function repairTail(raw: string): string {
  // A line that starts with `$$` or `\[` is a block formula if the line ends
  // with the opener or the closer, and a paragraph if text follows the closer:
  // it is held until the line ends and it is known which. So is a lone `$` or
  // `\`. A quote or list marker in front stays.
  const start = lastLineStart(raw);
  const line = raw.slice(start);
  const held = heldFormulaLine(line);
  if (held >= 0 && !isWithinCodeBlock(raw, start)) return raw.slice(0, start + held);
  if (openFormula(raw)) return raw.replace(/[ \t]+$/, "");
  return remend(raw, OPTIONS);
}
