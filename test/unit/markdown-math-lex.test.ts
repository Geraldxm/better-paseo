/**
 * Formula recognition: the `scan.ts` rules on their own, and the `math` /
 * `inlineMath` tokens in the whole lexer, next to the Markdown around them.
 * Cases U1-U21 of plan_opus.md §4.1, plus the example plugin's segmenter
 * cases (paseo-plugin-examples, `math/shared/math.test.ts`) in token form.
 */
import { describe, expect, it } from "vitest";
import type { Token, Tokens } from "../../client/vendor/marked";
import { lexBlock } from "../../client/components/markdown/lex";
import { createBlockCache, splitBlocks } from "../../client/components/markdown/blocks";
import { inlineMathStart, maskInlineMath, scanInlineMath } from "../../client/components/markdown/math/scan";
import type { InlineMathToken, MathToken } from "../../client/components/markdown/math/tokens";

type Found = { kind: "inline" | "display" | "block"; tex: string; closed?: boolean };

/** Every formula in the token tree, in source order, tables and lists included. */
function formulas(tokens: readonly Token[]): Found[] {
  const out: Found[] = [];
  const visit = (runs: readonly Token[] | undefined) => {
    for (const token of runs ?? []) {
      if (token.type === "math") {
        const math = token as unknown as MathToken;
        out.push({ kind: "block", tex: math.text, closed: math.closed });
        continue;
      }
      if (token.type === "inlineMath") {
        const math = token as unknown as InlineMathToken;
        out.push({ kind: math.display ? "display" : "inline", tex: math.text });
        continue;
      }
      if (token.type === "table") {
        const table = token as Tokens.Table;
        for (const cell of table.header) visit(cell.tokens);
        for (const row of table.rows) for (const cell of row) visit(cell.tokens);
        continue;
      }
      if (token.type === "list") {
        for (const item of (token as Tokens.List).items) visit(item.tokens);
        continue;
      }
      visit((token as Tokens.Generic).tokens);
    }
  };
  visit(tokens);
  return out;
}

const found = (markdown: string, open = false) => formulas(lexBlock(markdown, open));
const texOf = (markdown: string) => found(markdown).map((formula) => formula.tex);

/** The visible text of a paragraph's runs, formulas as `<tex>`. */
function runs(markdown: string): string {
  const paragraph = lexBlock(markdown).find((token) => token.type === "paragraph") as Tokens.Paragraph | undefined;
  const flat = (tokens: readonly Token[] = []): string => tokens.map((token) => {
    if (token.type === "inlineMath") return `<${(token as unknown as InlineMathToken).text}>`;
    if (token.type === "escape" || token.type === "text" || token.type === "codespan") {
      const children = (token as Tokens.Text).tokens;
      return children ? flat(children) : (token as Tokens.Text).text;
    }
    return `${token.type}(${flat((token as Tokens.Generic).tokens)})`;
  }).join("");
  return flat(paragraph?.tokens);
}

describe("scanInlineMath", () => {
  it("reads the four inline delimiters", () => {
    expect(scanInlineMath("$x^2$ rest")).toEqual({ length: 5, text: "x^2", display: false });
    expect(scanInlineMath("\\( a+b \\) rest")).toEqual({ length: 9, text: "a+b", display: false });
    expect(scanInlineMath("$$\\frac{a}{b}$$")).toEqual({ length: 15, text: "\\frac{a}{b}", display: true });
    expect(scanInlineMath("\\[ \\int_0^1 x dx \\]")).toEqual({ length: 19, text: "\\int_0^1 x dx", display: true });
  });

  it("leaves prices, a space after the opener and an unclosed dollar alone", () => {
    expect(scanInlineMath("$20 to $30")).toBeNull();
    expect(scanInlineMath("$ x $")).toBeNull();
    expect(scanInlineMath("$x stays text")).toBeNull();
    expect(scanInlineMath("$x$1")).toBeNull();
    expect(scanInlineMath("$5-$10")).toBeNull();
  });

  it("never crosses a line break or a backtick with a single dollar", () => {
    expect(scanInlineMath("$a\nb$")).toBeNull();
    expect(scanInlineMath("$a `x` b$")).toBeNull();
  });

  it("keeps an escaped dollar inside a formula", () => {
    expect(scanInlineMath("$a + \\$ + b$")).toEqual({ length: 12, text: "a + \\$ + b", display: false });
  });

  it("reports a `$$` with no partner, so its second dollar is not tried again", () => {
    expect(scanInlineMath("$$x$")).toBe("$$");
    expect(scanInlineMath("$$ half")).toBe("$$");
  });

  it("finds where a formula could open, skipping escapes", () => {
    expect(inlineMathStart("ab $c")).toBe(3);
    expect(inlineMathStart("ab \\$c \\(d")).toBe(7);
    expect(inlineMathStart("a \\\\(b")).toBeUndefined();
    expect(inlineMathStart("plain")).toBeUndefined();
  });

  it("masks the inside of formulas for emphasis pairing, keeping the length", () => {
    const src = "*a $x*y$ b* \\(c_d\\)";
    const masked = maskInlineMath(src);
    expect(masked).toHaveLength(src.length);
    expect(masked).toBe("*a $aaa$ b* \\(aaa\\)");
    expect(maskInlineMath("price $5 and $6")).toBe("price $5 and $6");
  });
});

describe("formula tokens", () => {
  it("U1-U3, U5: inline formulas keep the sentence around them", () => {
    expect(runs("设 $x^2+y^2=1$ 为圆")).toBe("设 <x^2+y^2=1> 为圆");
    expect(runs("由 \\(a+b\\) 得")).toBe("由 <a+b> 得");
    expect(found("见 \\[x\\] 式")).toEqual([{ kind: "display", tex: "x" }]);
    expect(found("a $b$ c $$d$$ e").map((formula) => formula.kind)).toEqual(["inline", "display"]);
  });

  it("U2, U4: block formulas on lines of their own, with the prose around them", () => {
    expect(lexBlock("$$\nE=mc^2\n$$")[0]).toMatchObject({ type: "math", text: "E=mc^2", closed: true, delimiter: "$$" });
    const tokens = lexBlock("前文\n\\[\n\\int_0^1 f\n\\]\n\n后文").filter((token) => token.type !== "space");
    expect(tokens.map((token) => token.type)).toEqual(["paragraph", "math", "paragraph"]);
    expect(tokens[1]).toMatchObject({ text: "\\int_0^1 f", delimiter: "\\[" });
    expect(found("$$\nline one\n\nline two\n$$")).toEqual([{ kind: "block", tex: "line one\n\nline two", closed: true }]);
  });

  it("U6, U7: environments keep their `&` and `\\\\`", () => {
    const aligned = "\\begin{aligned} f &= x^2 \\\\ g &= \\frac1x \\end{aligned}";
    expect(texOf(`$$\n${aligned}\n$$`)).toEqual([aligned]);
    expect(texOf("$$A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}$$")).toEqual(["A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}"]);
    expect(texOf("$|x|=\\begin{cases}x & x\\ge 0\\\\ -x & x<0\\end{cases}$")).toHaveLength(1);
  });

  it("U8, U9: the reported formulas", () => {
    expect(texOf("$\\mathbb{E}[X],\\ \\mathbb{R}$ and $\\lVert x\\rVert_2$")).toEqual(["\\mathbb{E}[X],\\ \\mathbb{R}", "\\lVert x\\rVert_2"]);
  });

  it("U10: prices stay text", () => {
    for (const text of ["价格 $20 到 $30", "costs $5.", "$5-$10", "$x$1", "预算 $20 到 $30 元", "| < $20 | 翻倍 |", "$ x $"]) {
      expect(found(text)).toEqual([]);
    }
  });

  it("U11, U12: code spans and code blocks stay code", () => {
    expect(found("运行 `echo $HOME $x$`")).toEqual([]);
    expect(found("use `$x$` here")).toEqual([]);
    expect(found("``code ``` $x$``")).toEqual([]);
    expect(found("```tex\n$$x$$\n```")).toEqual([]);
    expect(found("```ts\nconst a = $$x$$;\n```")).toEqual([]);
    expect(found("~~~\n$$\n~~~")).toEqual([]);
    expect(found("    $x$ indented\n")).toEqual([]);
    expect(found("Text\n\n    \\[x\\]\n")).toEqual([]);
  });

  it("U13: a malformed formula is still one token (KaTeX decides later)", () => {
    expect(texOf("$\\frac{a$")).toEqual(["\\frac{a"]);
    expect(texOf("$$\\begin{pmatrix}1$$")).toEqual(["\\begin{pmatrix}1"]);
  });

  it("U14-U16: formulas inside bold, links, tables, lists, headings and quotes", () => {
    expect(runs("**粗体 $a$** 与 [链接 $b$](https://x.io)")).toBe("strong(粗体 <a>) 与 link(链接 <b>)");
    expect(texOf("| 量 | 值 |\n|---|---|\n| $\\alpha$ | $\\sum_{i=1}^n i$ |")).toEqual(["\\alpha", "\\sum_{i=1}^n i"]);
    expect(texOf("- 项 $x$\n  1. 子项 $$y$$")).toEqual(["x", "y"]);
    expect(texOf("## 标题 $z$")).toEqual(["z"]);
    expect(texOf("> 引 $w$\n>\n> $$\n> v\n> $$")).toEqual(["w", "v"]);
  });

  it("U17: emphasis never pairs with a `*` or `_` inside a formula", () => {
    expect(runs("*a $x*y$ b*")).toBe("em(a <x*y> b)");
    expect(runs("_$a_1$_")).toBe("em(<a_1>)");
    expect(runs("$a_1 * b_2$ and *em*")).toBe("<a_1 * b_2> and em(em)");
  });

  it("emphasis never pairs with a `*` inside a backslash-delimited formula", () => {
    // marked masks escaped punctuation (`\(` -> `++`) before the hook sees the text.
    expect(runs("*a \\(x*y\\) b*")).toBe("em(a <x*y> b)");
    expect(runs("*a \\[x*y\\] b*")).toBe("em(a <x*y> b)");
    expect(runs("**b \\(x*y\\) c** and _d \\(a_1\\) e_")).toBe("strong(b <x*y> c) and em(d <a_1> e)");
    expect(runs("*a \\(x*y\\) $u*v$ b*")).toBe("em(a <x*y> <u*v> b)");
  });

  it("U18: escaped dollars are literal", () => {
    expect(found("\\$5 和 \\$6")).toEqual([]);
    expect(runs("\\$5 和 \\$6")).toBe("$5 和 $6");
    expect(texOf("$a\\$b$")).toEqual(["a\\$b"]);
    expect(found("cost \\$5 and \\$9")).toEqual([]);
  });

  it("U19, U20: a display formula followed by text is not an unclosed block", () => {
    const tokens = lexBlock("$$x^2$$ is the value\n\nNext para").filter((token) => token.type !== "space");
    expect(tokens.map((token) => token.type)).toEqual(["paragraph", "paragraph"]);
    expect(runs("$$x^2$$ is the value")).toBe("<x^2> is the value");
    expect(found("$$a$$ x\n\n$$\nb\n$$")).toEqual([{ kind: "display", tex: "a" }, { kind: "block", tex: "b", closed: true }]);
    // A `$$` line that starts no block does not cut the paragraph above it.
    expect(lexBlock("para\n$$x$$ more").filter((token) => token.type !== "space")).toHaveLength(1);
  });

  it("U21: URLs keep their dollars", () => {
    expect(found("https://x.io/?a=$b$ 与 www.y.io/$c$")).toEqual([]);
  });

  it("keeps formulas on later lines after a price list, and after a rejected dollar", () => {
    expect(texOf("$1 $2 $3\nlater $x$")).toEqual(["x"]);
    expect(texOf("cost $1 then \\(x\\)")).toEqual(["x"]);
  });

  it("an unclosed block opener: a math block while streaming, text once the reply is finished", () => {
    expect(found("$$\n\\frac{a", true)).toEqual([{ kind: "block", tex: "\\frac{a", closed: false }]);
    expect(found("\\[\n\\frac{a", true)).toEqual([{ kind: "block", tex: "\\frac{a", closed: false }]);
    const finished = lexBlock("$$\na\n\n**后文**").filter((token) => token.type !== "space");
    expect(finished.map((token) => token.type)).toEqual(["paragraph", "paragraph"]);
    expect(runs("$$\na")).toBe("$$\na");
    expect((finished[1] as Tokens.Paragraph).tokens[0]).toMatchObject({ type: "strong", text: "后文" });
    expect(found("$$ half")).toEqual([]);
    expect(found("$$x$")).toEqual([]);
    expect(runs("$$x$")).toBe("$$x$");
  });

  it("round-trips: the blocks of a reply join back into it, streaming or not", () => {
    const text = "# T $a$\n\n$$\nb\n$$\n\n\\[\nc\n\\]\n\npara $$d$$ x \\(e\\)\n\n$$\nf\n\n**g**";
    for (const stream of [false, true]) {
      expect(splitBlocks(text, undefined, true, stream).join("")).toBe(text);
      const cache = createBlockCache();
      for (let at = 1; at <= text.length; at++) {
        expect(splitBlocks(text.slice(0, at), cache, true, stream).join("")).toBe(text.slice(0, at));
      }
    }
  });
});

describe("formula lexing cost", () => {
  /** Best of three lexes of a fresh line of `count` prices, none a formula, in ms. */
  function priceLine(count: number, salt: string): number {
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
      const prices = Array.from({ length: count }, (_, index) => `$${index + 1}`).join(" ") + ` ${salt}${run}`;
      const started = performance.now();
      expect(found(prices)).toEqual([]);
      best = Math.min(best, performance.now() - started);
    }
    return best;
  }

  it("grows about linearly with a line of prices, not with its square", () => {
    priceLine(1000, "warm");
    // Large enough that timer noise on a loaded machine stays small next to them.
    const small = priceLine(4000, "a");
    const large = priceLine(16000, "b");
    // Four times the prices: about 4x for a linear scan, 16x for a quadratic one.
    expect(large / Math.max(small, 2)).toBeLessThan(8);
  });

  it("still finds a formula after a long line of prices, and on it", () => {
    const prices = Array.from({ length: 3000 }, (_, index) => `$${index + 1}`).join(" ");
    expect(texOf(`$x^2$ then ${prices}`)).toEqual(["x^2"]);
    expect(texOf(`${prices}\nthen $y$`)).toEqual(["y"]);
    expect(texOf(`*${prices} \\(a*b\\) end*`)).toEqual(["a*b"]);
  });
});

describe("block formula starts", () => {
  it("only a line that starts a block formula cuts a paragraph", () => {
    for (const open of [false, true]) {
      expect(lexBlock("值 $$x^2$$", open).map((token) => token.type)).toEqual(["paragraph"]);
      expect(lexBlock("the value is $$x^2$$\nnext", open).map((token) => token.type)).toEqual(["paragraph"]);
      expect(lexBlock("a\n$$\nx\n$$", open).map((token) => token.type)).toEqual(["paragraph", "math"]);
    }
  });
});

describe("emphasis masking around code", () => {
  it("does not mask from inside a code span", () => {
    expect(maskInlineMath("*a [aaaa] b*", "*a `\\(x` b*")).toBe("*a [aaaa] b*");
    expect(maskInlineMath("*a ++x*y++ b*", "*a \\(x*y\\) b*")).toBe("*a ++aaa++ b*");
  });
});

describe("formulas streaming inside quotes and lists", () => {
  const inner = (markdown: string, open: boolean) => {
    const container = lexBlock(markdown, open).find((token) => token.type === "blockquote" || token.type === "list")!;
    const tokens = container.type === "list" ? (container as Tokens.List).items[0]!.tokens : (container as Tokens.Blockquote).tokens;
    return tokens.filter((token) => token.type !== "space").map((token) => token.type);
  };

  it("keeps an unclosed formula a math block while it streams", () => {
    expect(inner("> $$\n> x_1\n>\n> **y**", true)).toEqual(["math"]);
    expect(inner("> \\[\n> x_1", true)).toEqual(["math"]);
    expect(inner("- $$\n  x_1\n\n  **y**", true)).toEqual(["math"]);
    expect(inner("1. \\[\n   x_1", true)).toEqual(["math"]);
  });

  it("and text in a finished reply, like at the top level", () => {
    expect(inner("> $$\n> x_1\n>\n> **y**", false)).toEqual(["paragraph", "paragraph"]);
    expect(inner("- $$\n  x_1\n\n  **y**", false)).toEqual(["paragraph", "paragraph"]);
  });

  it("splits the same way through the block splitter", () => {
    const blocks = splitBlocks("Intro\n\n> $$\n> x_1\n>\n> **y**", undefined, true, true);
    expect(blocks).toHaveLength(2);
    expect(inner(blocks[1]!, true)).toEqual(["math"]);
  });
});
