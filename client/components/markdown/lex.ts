/**
 * marked, configured once for the whole engine, and the per-block lexer.
 *
 * Each block is lexed on its own (`blocks.ts` splits the message first), and
 * the result is kept in an LRU keyed by the block's source: a finished block
 * of a streaming reply, or the same snippet in another message, is never
 * lexed twice. Pure module: no React.
 */
import { Lexer, type MarkedOptions, type Token, type TokenizerThis } from "../../vendor/marked";
import { perfCount, perfOn } from "../../debug/perf";
import { insightStart, insightTokenizer } from "./insight";
import { codexBlockStart, codexBlockTokenizer, codexInlineStart, codexInlineTokenizer } from "./codex";
import { inlineMathStart, inlineMathTokenizer, mathBlockStart, mathBlockTokenizer, mathHooks, searchedOnce, trackInlineSource } from "./math/tokens";

// Formula masking for emphasis reads each run as written (`math/tokens.ts`).
trackInlineSource(Lexer);

// Formulas cut a run into more tokens; a start finder that searches to the end
// of the run must not read it again after each one.
const codexStart = searchedOnce(codexInlineStart);

/** Block formulas (`$$`, `\[`) and inline ones: `math/tokens.ts`. */
export type { InlineMathToken, MathToken } from "./math/tokens";

const BARE_URL_START = /^(?:(?:https?|ftp):\/\/|www\.)/i;

/**
 * CJK and full-width punctuation: dashes, curly quotes, the ellipsis, the CJK
 * symbols block (、。「」…) and the full-width forms (，：；！？（）…).
 * A URL never contains these unencoded, but a Chinese sentence puts one right
 * after a URL without a space.
 */
const WIDE_PUNCTUATION = /[\u2014\u2018-\u201f\u2026\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/;

/**
 * A bare URL that stops at CJK punctuation. GFM's extended autolink runs to
 * the next space or `<`, so in `打开 http://a.io/x，然后看。` the link would take
 * `，然后看。` too. Only the URL is cut: the rest goes back to the lexer, so its
 * markdown still renders. CJK letters are left in the URL (`/wiki/中文`).
 */
function bareUrlTokenizer(this: TokenizerThis, src: string): Token | undefined {
  if (this.lexer.state.inLink || !BARE_URL_START.test(src)) return undefined;
  const stop = src.search(WIDE_PUNCTUATION);
  if (stop < 0) return undefined;
  return this.lexer.options.tokenizer?.url(src.slice(0, stop)) ?? undefined;
}

/**
 * The options every lexer in the engine uses. Extensions are given in the
 * shape `marked.use` would build, so no global marked instance is touched.
 */
export const LEXER_OPTIONS: MarkedOptions = {
  gfm: true,
  hooks: mathHooks,
  extensions: {
    renderers: {},
    childTokens: {},
    block: [mathBlockTokenizer as never, insightTokenizer, codexBlockTokenizer as never],
    inline: [bareUrlTokenizer as never, inlineMathTokenizer as never, codexInlineTokenizer as never],
    startBlock: [mathBlockStart as never, insightStart, codexBlockStart],
    startInline: [inlineMathStart, codexStart as never],
  },
};

const LITERAL_OPTIONS: MarkedOptions = {
  ...LEXER_OPTIONS,
  extensions: {
    renderers: {}, childTokens: {},
    block: [mathBlockTokenizer as never, insightTokenizer],
    inline: [bareUrlTokenizer as never, inlineMathTokenizer as never],
    startBlock: [mathBlockStart as never, insightStart],
    startInline: [inlineMathStart],
  },
};

// While a reply streams, an unclosed `$$` or `\[` holds the rest of the text
// (`math/tokens.ts`); in a finished reply it is plain text.
const STREAM_LEXER_OPTIONS = { ...LEXER_OPTIONS, bcMathStream: true } as MarkedOptions;
const STREAM_LITERAL_OPTIONS = { ...LITERAL_OPTIONS, bcMathStream: true } as MarkedOptions;

/**
 * Streaming changes the lex only where a block formula can open: anywhere a
 * `$$` or `\[` appears, at the top level or behind a quote or list marker.
 * Text without one keeps the cache entries of a finished reply.
 */
function mayOpenFormula(text: string): boolean {
  return text.includes("$$") || text.includes("\\[");
}

function optionsFor(codex: boolean, stream: boolean): MarkedOptions {
  if (stream) return codex ? STREAM_LEXER_OPTIONS : STREAM_LITERAL_OPTIONS;
  return codex ? LEXER_OPTIONS : LITERAL_OPTIONS;
}

/**
 * Block-level tokens only: what the splitter needs, without inline work.
 * `stream`: the text is a reply that is still being written.
 */
export function lexBlockTokens(markdown: string, codex = true, stream = false): Token[] {
  return new Lexer(optionsFor(codex, stream && mayOpenFormula(markdown))).blockTokens(markdown);
}

const LRU_LIMIT = 500;
const lru = new Map<string, Token[]>();

/**
 * Streaming tails, kept apart from the LRU. Each chunk makes a new tail that
 * is never drawn again, so in the LRU they would push out finished blocks and
 * hold hundreds of partial copies of the same paragraph (about 2.5 MB after
 * `markdown-long`). A few slots cover the replies streaming at once and the
 * probe's second read of the same tail.
 */
const TAIL_LIMIT = 8;
const tails = new Map<string, Token[]>();

/**
 * The full token tree (block and inline) of one block's source. Callers must
 * treat the result as read-only: it is shared by every block with this
 * source. `open` marks the tail of a reply that is still streaming.
 */
export function lexBlock(raw: string, open = false, codex = true): Token[] {
  // Only an open tail with a block formula opener lexes differently while streaming.
  const stream = open && mayOpenFormula(raw);
  const key = (codex ? "1" : "0") + (stream ? "s" : "") + raw;
  const options = optionsFor(codex, stream);
  const hit = lru.get(key);
  if (hit !== undefined) {
    // Re-inserting moves the key to the young end of the insertion order.
    lru.delete(key);
    lru.set(key, hit);
    return hit;
  }
  if (!open && perfOn()) perfCount("md.lexFinalMiss");
  if (open) {
    const tail = tails.get(key);
    if (tail !== undefined) return tail;
    const tokens: Token[] = Lexer.lex(raw, options);
    tails.set(key, tokens);
    if (tails.size > TAIL_LIMIT) {
      const oldest = tails.keys().next().value;
      if (oldest !== undefined) tails.delete(oldest);
    }
    return tokens;
  }
  const tokens: Token[] = Lexer.lex(raw, options);
  lru.set(key, tokens);
  while (lru.size > LRU_LIMIT) {
    const oldest = lru.keys().next().value;
    if (oldest === undefined) break;
    lru.delete(oldest);
  }
  return tokens;
}

/** The kind a reader sees for a block: its first token that is not blank space. */
export function blockKind(tokens: readonly Token[]): string {
  for (const token of tokens) {
    if (token.type !== "space" && token.type !== "def") return token.type;
  }
  return "empty";
}

const WARM_UP_SAMPLE =
  "# a\n\nb **c** *d* ~~e~~ `f` [g](https://h.io) www.i.io\n\n- j\n  - [x] k\n\n1. l\n\n> m\n\n" +
  "| n | o |\n| :- | -: |\n| 1 | 2 |\n\n```ts\nconst p = 1;\n```\n\n$$\nq\n$$\n\nr $s$ \\(t\\) $5\n";

/**
 * Runs the lexer once over every construct, outside any render. The first
 * lex in a fresh runtime compiles marked's expressions, which would otherwise
 * land on the first reply's commit. Nothing is cached.
 */
export function warmLexer(): void {
  Lexer.lex(WARM_UP_SAMPLE, LEXER_OPTIONS);
}

/** Test seam: the LRU's current size. */
export function lexCacheSize(): number {
  return lru.size;
}
