/**
 * Formulas as marked tokens. Each formula becomes one token, so the reply's
 * other Markdown (bold, links, tables, lists, code) lexes and draws as it did,
 * with the formula as one node among them.
 *
 * - `math` (block): `$$ ... $$` or `\[ ... \]` on lines of their own. The type
 *   name is the one this engine used before typesetting (plan D6), so block
 *   selection, `blockKind` and the flip probe keep treating it as a block.
 * - `inlineMath`: `$...$`, `\(...\)`, and `$$...$$` / `\[...\]` inside a
 *   paragraph (`display: true`). Rules in `scan.ts`.
 *
 * An unclosed block formula is a math block only while the reply streams
 * (the lexer's options carry `bcMathStream`): it then holds the rest of the
 * text, so a formula being written is a math block from its first character.
 * In a finished reply the opener is plain text and what follows it is
 * ordinary Markdown.
 */
import type { MarkedOptions, Token, TokenizerThis } from "../../../vendor/marked";
import { createScanMemo, maskInlineMath, scanInlineMath, type ScanMemo } from "./scan";

/** marked's `startInline` for formulas: `scan.ts`. */
export { inlineMathStart } from "./scan";

export interface MathToken {
  type: "math";
  raw: string;
  text: string;
  closed: boolean;
  delimiter: "$$" | "\\[";
}

export interface InlineMathToken {
  type: "inlineMath";
  raw: string;
  text: string;
  display: boolean;
}

/** Lexer options of a reply that is still streaming: unclosed block formulas hold the rest. */
export interface MathStreamOptions {
  bcMathStream?: boolean;
}

// The inside may not contain the closer, so `$$a$$ x\n\n$$\nb\n$$` cannot pair
// its first `$$` with the last one.
const DOLLAR_CLOSED_RE = /^ {0,3}\$\$((?:(?!\$\$)[\s\S])*?)\$\$[ \t]*(?:\n+|$)/;
// Unclosed: no `$$` anywhere after the opener.
const DOLLAR_OPEN_RE = /^ {0,3}\$\$((?:(?!\$\$)[\s\S])*)$/;
const BRACKET_CLOSED_RE = /^ {0,3}\\\[((?:(?!\\\])[\s\S])*?)\\\][ \t]*(?:\n+|$)/;
const BRACKET_OPEN_RE = /^ {0,3}\\\[((?:(?!\\\])[\s\S])*)$/;
// After a line break only: marked hands `startBlock` the paragraph without its
// first character, so the start of that string is not the start of a line.
const BLOCK_START_RE = /\n {0,3}(?:\$\$|\\\[)/g;

function streaming(lexer: TokenizerThis["lexer"] | undefined): boolean {
  return (lexer?.options as MathStreamOptions | undefined)?.bcMathStream === true;
}

function blockMath(src: string, stream: boolean): MathToken | undefined {
  const dollar = src.trimStart().startsWith("$$");
  const closed = (dollar ? DOLLAR_CLOSED_RE : BRACKET_CLOSED_RE).exec(src);
  const delimiter = dollar ? "$$" : "\\[";
  if (closed !== null) {
    const text = (closed[1] ?? "").trim();
    // `$$$$` is not a formula.
    if (text !== "") return { type: "math", raw: closed[0], text, closed: true, delimiter };
    return undefined;
  }
  if (!stream) return undefined;
  const open = (dollar ? DOLLAR_OPEN_RE : BRACKET_OPEN_RE).exec(src);
  if (open === null) return undefined;
  return { type: "math", raw: open[0], text: (open[1] ?? "").trim(), closed: false, delimiter };
}

/** Block tokenizer: a formula on lines of its own. */
export function mathBlockTokenizer(this: TokenizerThis | undefined, src: string): MathToken | undefined {
  if (!/^ {0,3}(?:\$\$|\\\[)/.test(src)) return undefined;
  return blockMath(src, streaming(this?.lexer));
}

/**
 * Where a block formula could interrupt a paragraph. Only a line that really
 * starts one counts, so `para\n$$x$$ more` stays one paragraph.
 */
export function mathBlockStart(this: TokenizerThis | undefined, src: string): number | undefined {
  const stream = streaming(this?.lexer);
  BLOCK_START_RE.lastIndex = 0;
  for (let match = BLOCK_START_RE.exec(src); match !== null; match = BLOCK_START_RE.exec(src)) {
    const index = match.index + 1;
    if (blockMath(src.slice(index), stream) !== undefined) return index;
  }
  return undefined;
}

/** Inline tokenizer: a formula inside a run of text. */
export function inlineMathTokenizer(this: { lexer?: SourceHolder } | undefined, src: string): Token | undefined {
  // Scanned in the whole run, with the lexer's memo, so each opener of a line
  // of prices does not read the rest of the line again (`ScanMemo`).
  const lexer = this?.lexer;
  const run = lexer?.bcInlineSource;
  const at = run === undefined ? -1 : run.length - src.length;
  // marked hands each tokenizer the rest of the run: a suffix of it.
  const suffix = at >= 0 && run!.charCodeAt(at) === src.charCodeAt(0) && run!.charCodeAt(run!.length - 1) === src.charCodeAt(src.length - 1);
  const match = suffix
    ? scanInlineMath(run!, at, lexer!.bcScanMemo ??= createScanMemo())
    : scanInlineMath(src, 0);
  if (match === null) return undefined;
  // A `$$` with no partner: both dollars stay text.
  if (match === "$$") return { type: "text", raw: "$$", text: "$$" } as Token;
  const token: InlineMathToken = { type: "inlineMath", raw: src.slice(0, match.length), text: match.text, display: match.display };
  return token as unknown as Token;
}

/** The run of inline Markdown a lexer is reading, as written, and what scans of it learnt. */
type SourceHolder = { bcInlineSource?: string; bcScanMemo?: ScanMemo };

/**
 * Makes every lexer remember the run of inline Markdown it is reading, for
 * `mathHooks`: marked hands the hook a copy with escaped punctuation masked,
 * where `\(` is no longer a delimiter. Runs nest (a `strong` lexes its text
 * inside its parent's run), so the previous run is put back after each.
 */
export function trackInlineSource(lexer: { prototype: object }): void {
  const proto = lexer.prototype as { inlineTokens: (src: string, tokens?: Token[]) => Token[]; bcTracked?: boolean };
  if (proto.bcTracked) return;
  const inlineTokens = proto.inlineTokens;
  proto.inlineTokens = function track(this: SourceHolder, src: string, tokens?: Token[]) {
    const previous = this.bcInlineSource;
    this.bcInlineSource = src;
    try {
      return inlineTokens.call(this, src, tokens);
    } finally {
      this.bcInlineSource = previous;
    }
  };
  proto.bcTracked = true;
}

type StartFinder = (src: string) => number | undefined;
type StartMemo = { run: string; from: number; index: number };

/**
 * A `startInline` function that searches each run once. marked calls it with
 * what is left of the run after every token; a finder that searches to the
 * end (`indexOf`) then reads a long line once per token, and formulas cut a
 * line of prices into one token per dollar. The first match a search from
 * `from` found (or none) is the first match from any later point up to it.
 */
export function searchedOnce(find: StartFinder) {
  const memos = new WeakMap<object, StartMemo>();
  return function start(this: { lexer?: SourceHolder } | undefined, src: string): number | undefined {
    const lexer = this?.lexer;
    const run = lexer?.bcInlineSource;
    if (!lexer || run === undefined || src.length > run.length) return find(src);
    const offset = run.length - src.length;
    const memo = memos.get(lexer);
    if (memo && memo.run === run && offset >= memo.from && (memo.index < 0 || memo.index >= offset)) {
      return memo.index < 0 ? undefined : memo.index - offset;
    }
    const found = find(src);
    memos.set(lexer, { run, from: offset, index: found === undefined ? -1 : offset + found });
    return found;
  };
}

/** marked's hook: the inside of a formula takes no part in `*` / `_` pairing. */
export const mathHooks = {
  emStrongMask(this: { lexer?: SourceHolder }, src: string): string {
    return maskInlineMath(src, this.lexer?.bcInlineSource);
  },
} as unknown as MarkedOptions["hooks"];

/** Whether a raw block starts with a block formula that never closed. */
export function unclosedMathBlock(raw: string): boolean {
  const body = raw.replace(/^ {0,3}/, "");
  if (body.startsWith("$$")) return (body.match(/\$\$/g) ?? []).length % 2 === 1;
  return body.startsWith("\\[") && body.indexOf("\\]", 2) < 0;
}
