/**
 * Where a formula starts and ends inside a run of inline Markdown. Pure
 * functions over a string and an index: no marked, no React.
 *
 * The delimiters follow what agents write (GitHub's plus the LaTeX aliases):
 * `$...$` and `\(...\)` inline, `$$...$$` and `\[...\]` as display formulas
 * inside a paragraph. Block formulas (on lines of their own) are matched by
 * the block tokenizer in `tokens.ts`.
 *
 * Rules that keep ordinary prose intact, from the math-render example plugin
 * (`shared/math.ts`, paseo-plugin-examples, Paseo PR #6705):
 * - an opening `$` must be followed by a non-space character;
 * - a closing `$` may not follow a space, may not be followed by a digit and
 *   may not be half of `$$`, so `$20 to $30` and `$5-$10` stay prices;
 * - a single-dollar formula never crosses a line break or a backtick;
 * - `\$` is a literal dollar, never a delimiter;
 * - a delimiter with no closing partner is text: a formula still streaming
 *   never swallows what follows.
 * Code spans and fenced code never get here: marked takes them first.
 *
 * Hermes: no classes, no lookbehind; ASCII only.
 */

export interface InlineMathMatch {
  /** Characters the formula takes, delimiters included. */
  length: number;
  /** The TeX between the delimiters, trimmed. */
  text: string;
  /** `$$` and `\[`: typeset in display style. */
  display: boolean;
}

const BACKSLASH = 92; // "\\"
const DOLLAR = 36; // "$"

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/**
 * What earlier scans of one string learnt, so a line of prices or a run of
 * unclosed `\(` is read once, not once per opener:
 * - a single-dollar opener in `[dollarFrom, dollarStop)` has no closer (one
 *   before it found none up to `dollarStop`, the end of its line or a backtick;
 *   a closer is valid or not whatever opened before it);
 * - `noClose[close]`: no `close` at or after that index.
 */
export interface ScanMemo {
  src: string;
  dollarFrom: number;
  dollarStop: number;
  noClose: Record<string, number>;
}

export function createScanMemo(): ScanMemo {
  return { src: "", dollarFrom: 0, dollarStop: 0, noClose: {} };
}

function memoFor(memo: ScanMemo | undefined, src: string): ScanMemo | undefined {
  if (memo && memo.src !== src) {
    memo.src = src;
    memo.dollarFrom = memo.dollarStop = 0;
    memo.noClose = {};
  }
  return memo;
}

/** Index of `close` at or after `from`, skipping backslash escapes, or -1. */
function findCloser(src: string, from: number, close: string): number {
  const first = close.charCodeAt(0);
  for (let index = from; index < src.length; index++) {
    const code = src.charCodeAt(index);
    if (code === first && src.startsWith(close, index)) return index;
    // `\x` is one unit: an escaped dollar, or `\\` (a TeX line break), never a closer.
    if (code === BACKSLASH) index++;
  }
  return -1;
}

/** Index of the `$` closing a single-dollar formula opened at `at`, or `-1 - stop`. */
function findDollarCloser(src: string, at: number): number {
  let index = at + 1;
  for (; index < src.length; index++) {
    const code = src.charCodeAt(index);
    if (code === 10 || code === 96) return -1 - index; // a line break or a backtick
    if (code === BACKSLASH) { index++; continue; }
    if (code !== DOLLAR) continue;
    // `$$` closes display math, not inline math.
    if (src.charCodeAt(index + 1) === DOLLAR) { index++; continue; }
    if (isSpace(src.charCodeAt(index - 1))) continue;
    if (isDigit(src.charCodeAt(index + 1))) continue;
    return index;
  }
  return -1 - index;
}

function delimited(src: string, at: number, open: string, close: string, display: boolean, memo?: ScanMemo): InlineMathMatch | null {
  const start = at + open.length;
  const none = memo?.noClose[close];
  if (none !== undefined && start >= none) return null;
  const end = findCloser(src, start, close);
  if (end < 0) {
    if (memo) memo.noClose[close] = start;
    return null;
  }
  const text = src.slice(start, end).trim();
  if (text === "") return null;
  return { length: end + close.length - at, text, display };
}

/**
 * The formula that opens at `src[at]`, or null. A `$$` with no partner is
 * reported as `"$$"`: the caller keeps both dollars as text, so the second is
 * not tried again as a single-dollar opener.
 */
export function scanInlineMath(src: string, at = 0, scanMemo?: ScanMemo): InlineMathMatch | "$$" | null {
  const memo = memoFor(scanMemo, src);
  const code = src.charCodeAt(at);
  if (code === DOLLAR) {
    if (src.charCodeAt(at + 1) === DOLLAR) return delimited(src, at, "$$", "$$", true, memo) ?? "$$";
    const next = src.charCodeAt(at + 1);
    if (Number.isNaN(next) || isSpace(next)) return null;
    if (memo && at > memo.dollarFrom && at < memo.dollarStop) return null;
    const end = findDollarCloser(src, at);
    if (end < 0) {
      if (memo) { memo.dollarFrom = at; memo.dollarStop = -1 - end; }
      return null;
    }
    return { length: end + 1 - at, text: src.slice(at + 1, end).trim(), display: false };
  }
  if (code === BACKSLASH) {
    const next = src.charCodeAt(at + 1);
    if (next === 40) return delimited(src, at, "\\(", "\\)", false, memo); // "("
    if (next === 91) return delimited(src, at, "\\[", "\\]", true, memo); // "["
  }
  return null;
}

/**
 * Where the next formula could open in `src`, for marked's `startInline`: the
 * first `$`, `\(` or `\[`, or undefined. A dollar after a backslash is skipped
 * (it is an escape), and so is the character after any backslash.
 */
export function inlineMathStart(src: string): number | undefined {
  for (let index = 0; index < src.length; index++) {
    const code = src.charCodeAt(index);
    if (code === DOLLAR) return index;
    if (code === BACKSLASH) {
      const next = src.charCodeAt(index + 1);
      if (next === 40 || next === 91) return index;
      index++;
    }
  }
  return undefined;
}

/**
 * `masked` with the inside of every formula replaced by `a`s of the same
 * length, for marked's `emStrongMask` hook: a `*` or `_` inside a formula
 * (`$a_1 * b_2$`, `\(x*y\)`) never pairs with one outside it. Formulas are
 * found in `raw`, the run as written: marked has already masked escaped
 * punctuation in `masked` (`\(` reads `++`), always keeping its length, and
 * code spans too.
 */
export function maskInlineMath(masked: string, raw = masked): string {
  if (raw.length !== masked.length) raw = masked;
  const memo = createScanMemo();
  let out = "";
  let copied = 0;
  for (let index = 0; index < raw.length; index++) {
    const code = raw.charCodeAt(index);
    if (code !== DOLLAR && code !== BACKSLASH) continue;
    // Inside a code span or link marked masked, nothing opens; an escape's `+` is fine.
    const seen = masked.charCodeAt(index);
    if (seen !== code && seen !== 43) continue;
    const match = scanInlineMath(raw, index, memo);
    if (match === "$$") { index++; continue; }
    if (match === null) {
      // A backslash escapes the next character.
      if (code === BACKSLASH) index++;
      continue;
    }
    // Every delimiter is two characters but the single dollar.
    const edge = code === DOLLAR && !match.display ? 1 : 2;
    const innerStart = index + edge;
    const innerEnd = index + match.length - edge;
    out += masked.slice(copied, innerStart) + "a".repeat(innerEnd - innerStart);
    copied = innerEnd;
    index += match.length - 1;
  }
  return copied === 0 ? masked : out + masked.slice(copied);
}
