/**
 * The nine kinds of unfinished syntax in requirement §6.5, streamed one
 * character at a time. Every intermediate state is snapshotted (what the tail
 * block is drawn as), and no block may change kind on the way: a block that
 * becomes a table, a list or code is that from its first visible character.
 */
import { describe, expect, it } from "vitest";
import { createBlockCache, splitBlocks } from "../../client/components/markdown/blocks";
import { blockKind, lexBlock } from "../../client/components/markdown/lex";
import { repairTail } from "../../client/components/markdown/repair";

const CASES: Record<string, string> = {
  "unclosed bold": "Some **bold text** and ***both*** here.",
  "unclosed inline code": "Run `npm test` before `git push`.",
  "unfinished fenced code": "Intro\n\n```ts\nconst a = 1;\n```\n\nAfter",
  "streaming table": "| Metric | Value |\n| :--- | ---: |\n| flips | 0 |\n| rpc | 1 |",
  "streaming ordered list": "1. one\n2. two\n10. ten",
  "multi-line quote": "> line one\n> line two\n>\n> second paragraph",
  "nested list": "- a\n  - b\n    - c\n- d",
  "unfinished link": "See [the docs](https://example.com/docs) now.",
  "math expression": "Energy:\n\n$$\nE = mc^2\n$$\n\nDone",
};

interface Step {
  prefix: string;
  /** Every block as drawn: the tail repaired, the rest as written. */
  drawn: string[];
  kinds: string[];
}

function stream(text: string): Step[] {
  const cache = createBlockCache();
  const steps: Step[] = [];
  for (let at = 1; at <= text.length; at++) {
    const prefix = text.slice(0, at);
    const blocks = splitBlocks(prefix, cache, true, true);
    const last = blocks.length - 1;
    const drawn = blocks.map((raw, index) => (index === last ? repairTail(raw) : raw));
    steps.push({ prefix, drawn, kinds: drawn.map((raw, index) => blockKind(lexBlock(raw, index === last))) });
  }
  return steps;
}

function flips(steps: Step[]): string[] {
  const out: string[] = [];
  const seen: string[] = [];
  for (const step of steps) {
    step.kinds.forEach((kind, index) => {
      const before = seen[index];
      if (before !== undefined && before !== "empty" && kind !== "empty" && before !== kind) {
        out.push(`${JSON.stringify(step.prefix)}: block ${index} ${before} -> ${kind}`);
      }
      seen[index] = kind;
    });
  }
  return out;
}

describe("streaming repair", () => {
  for (const [name, text] of Object.entries(CASES)) {
    it(`${name}: no block changes kind while it streams`, () => {
      expect(flips(stream(text))).toEqual([]);
    });

    it(`${name}: intermediate states`, () => {
      const lines = stream(text).map(
        (step) =>
          `${JSON.stringify(step.prefix)} => ${step.drawn.map((raw) => JSON.stringify(raw)).join(" + ")}  [${step.kinds.join(", ")}]`,
      );
      expect(lines).toMatchSnapshot();
    });
  }

  it("never touches the inside of an open fence", () => {
    expect(repairTail("```md\n- \n| a | b |\n**")).toBe("```md\n- \n| a | b |\n**");
  });

  it("completes a half-typed delimiter to the header's width, keeping alignment", () => {
    expect(repairTail("| a | b | c |\n| :-")).toBe("| a | b | c |\n| :- | --- | --- |");
  });

  it("leaves a finished table, link and emphasis as written", () => {
    const done = "| a |\n| --- |\n| 1 |\n\n[x](https://a.b) **b** `c`";
    expect(repairTail(done)).toBe(done);
  });
});

describe("streaming formulas", () => {
  const FORMULAS: Record<string, string> = {
    "dollar block": "说明:\n\n$$\n\\frac{a}{b}\n$$\n\n结束",
    "bracket block": "Then:\n\n\\[\nx^2\n\\]\n\nDone",
    "bracket block after a line": "Text\n\\[\nE=mc^2\n\\]\n\nAfter",
    "inline formulas": "由 $\\mathbb{E}[X]$ 与 \\(a+b\\) 得, 价格 $5.",
    "display inside a paragraph": "值 $$x^2$$ 后面接着文字\n\n下一段",
    "display formula starting a paragraph": "Intro\n\n$$x^2$$ is followed by text\n\n$$y$$\n\nnext",
  };
  for (const [name, text] of Object.entries(FORMULAS)) {
    it(`${name}: no block changes kind while it streams`, () => {
      expect(flips(stream(text))).toEqual([]);
    });
  }

  it("is a math block from the end of its `$$` or `\\[` line, and shows a lone `\\` only once it is more", () => {
    const kinds = (prefix: string) => stream(prefix).pop()!.kinds;
    expect(kinds("说明:\n\n$$")).toEqual(["paragraph", "empty"]);
    expect(kinds("说明:\n\n$$\n")).toEqual(["paragraph", "math"]);
    expect(kinds("说明:\n\n$$\n\\fr")).toEqual(["paragraph", "math"]);
    expect(kinds("Then:\n\n\\[\n")).toEqual(["paragraph", "math"]);
    expect(repairTail("Then:\n\n\\")).toBe("Then:\n\n");
  });

  it("holds a line that starts with a formula until it is a block or a paragraph", () => {
    expect(repairTail("Intro\n\n$$x^2$$")).toBe("Intro\n\n");
    expect(repairTail("$$x^2$$ is")).toBe("");
    expect(repairTail("\\[x\\] and")).toBe("");
    expect(repairTail("$$x^2$$\n")).toBe("$$x^2$$\n");
    expect(repairTail("$$\nx")).toBe("$$\nx");
    expect(repairTail("```\n$$x")).toBe("```\n$$x");
  });

  it("holds formula lines in quotes and lists too, keeping the marker", () => {
    expect(repairTail("> $")).toBe("> ");
    expect(repairTail("> $$")).toBe("> ");
    expect(repairTail("> \\[")).toBe("> ");
    expect(repairTail("- $$x$$ t")).toBe("- ");
    expect(repairTail("1. \\")).toBe("1. ");
    // An open formula in a quote is TeX: remend keeps its hands off (`[` of `\[`, a lone `_`).
    expect(repairTail("> \\[\n> x_1")).toBe("> \\[\n> x_1");
    expect(repairTail("> $$\n> a_")).toBe("> $$\n> a_");
  });

  it("keeps what is inside a quote or list a formula from the end of its opening line", () => {
    for (const text of ["> $$\n> x_1\n> $$\n\nafter", "> \\[\n> a\n> \\]\n", "1. \\[\n   x\n   \\]"]) {
      const inner: string[] = [];
      for (let at = 1; at <= text.length; at++) {
        const blocks = splitBlocks(text.slice(0, at), createBlockCache(), true, true);
        const container = lexBlock(repairTail(blocks[0]!), blocks.length === 1)[0] as { tokens?: { type: string }[]; items?: { tokens: { type: string }[] }[] } | undefined;
        const kids = container?.items ? container.items[0]?.tokens : container?.tokens;
        const kind = kids?.find((token) => token.type !== "space")?.type;
        if (kind !== undefined && inner[inner.length - 1] !== kind) inner.push(kind);
      }
      expect(inner, text).toEqual(["math"]);
    }
  });

  it("holds an inline formula being written from its opener, but never a price", () => {
    expect(repairTail("由 \\(a+")).toBe("由");
    expect(repairTail("由 $\\mathbb{E}[")).toBe("由");
    expect(repairTail("由 $\\mathbb{E}[X]$ 得")).toBe("由 $\\mathbb{E}[X]$ 得");
    expect(repairTail("价格 $5 到 $")).toBe("价格 $5 到 $");
    expect(repairTail("价格 $5")).toBe("价格 $5");
    // Only the last line: an opener left on an earlier line is text.
    expect(repairTail("a \\(b\nc")).toBe("a \\(b\nc");
    // Not inside code.
    expect(repairTail("run `\\(` now")).toBe("run `\\(` now");
    expect(repairTail("```\n\\(x")).toBe("```\n\\(x");
    // Not inside an open block formula.
    expect(repairTail("$$\n\\(x")).toBe("$$\n\\(x");
  });
});
