/**
 * The KaTeX the plugin server hands to web clients (`server/katex-assets.ts`),
 * evaluated the way the client does it (`new Function` over the UMD build),
 * with the options every formula is typeset with (`math/config.ts`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KATEX_ASSETS } from "../../server/katex-assets";
import { katexOptions } from "../../client/components/markdown/math/config";

interface Katex {
  version: string;
  renderToString(tex: string, options: object): string;
}

function loadKatex(): Katex {
  const module = { exports: {} as Record<string, unknown> };
  new Function("module", "exports", `${KATEX_ASSETS.code}\n//# sourceURL=better-paseo-katex.js`)(module, module.exports);
  return ((module.exports as { default?: unknown }).default ?? module.exports) as Katex;
}

const katex = loadKatex();
const render = (tex: string, display = false) => katex.renderToString(tex, katexOptions(display));

describe("the vendored KaTeX", () => {
  it("is the pinned release, and the stylesheet carries every face", () => {
    const pinned = JSON.parse(readFileSync(path.resolve(__dirname, "../../tools/vendor-katex/package.json"), "utf8"));
    expect(KATEX_ASSETS.version.split("+")[0]).toBe(pinned.devDependencies.katex);
    expect(katex.version).toBe(pinned.devDependencies.katex);
    expect(KATEX_ASSETS.css).not.toMatch(/url\(fonts\//);
    expect(KATEX_ASSETS.css.match(/data:font\/woff2;base64,/g)).toHaveLength(20);
    expect(KATEX_ASSETS.css).toContain("KaTeX_Main");
  });

  it("carries KaTeX's MIT notice in the code and the stylesheet a web client receives", () => {
    for (const asset of [KATEX_ASSETS.code, KATEX_ASSETS.css]) {
      const head = asset.slice(0, 2000);
      expect(head.startsWith("/*!")).toBe(true);
      expect(head).toContain(`KaTeX ${katex.version}`);
      expect(head).toContain("Copyright (c) 2013-2020 Khan Academy and other contributors");
      expect(head).toContain("Permission is hereby granted, free of charge");
      expect(head).toContain("The above copyright notice and this permission notice shall be included");
    }
  });

  it("is ASCII only", () => {
    const file = readFileSync(path.resolve(__dirname, "../../server/katex-assets.ts"), "utf8");
    expect(/[^\x00-\x7f]/.test(file)).toBe(false);
  });
});

describe("typesetting with the plugin's options", () => {
  it("draws double-struck letters with KaTeX's own face", () => {
    const html = render(String.raw`\mathbb{E}[X],\ \mathbb{R}`);
    expect(html).toContain("mathbb");
    expect(html).toContain('mathvariant="double-struck"');
  });

  it("draws a norm as the parallel sign, not slashes", () => {
    expect(render(String.raw`\lVert x\rVert_2 \le \|y\|`)).toContain("∥");
  });

  it("aligns aligned columns and stretches matrix and cases delimiters", () => {
    const aligned = render(String.raw`\begin{aligned} f(x) &= x^2 + 1 \\ g(x) &= \frac{1}{x+1} \end{aligned}`, true);
    expect(aligned).toContain("col-align-r");
    expect(aligned).toContain("col-align-l");
    expect(render(String.raw`A=\begin{pmatrix}1&2\\3&4\end{pmatrix}`, true)).toContain("delimsizing");
    expect(render(String.raw`|x|=\begin{cases}x & x\ge 0\\ -x & x<0\end{cases}`, true)).toContain("delimsizing");
  });

  it("marks display output for centring", () => {
    expect(render("x", true)).toContain("katex-display");
    expect(render("x", true)).not.toContain("fleqn");
  });

  it("throws on a formula it cannot read, so the caller draws the source", () => {
    expect(() => render(String.raw`\frac{a`)).toThrow();
    expect(() => render(String.raw`\begin{pmatrix}1`)).toThrow();
    expect(() => render(String.raw`\badcommand{x}`)).toThrow();
  });

  it("never draws a link, an image or raw HTML from untrusted TeX", () => {
    for (const tex of [
      String.raw`\href{javascript:alert(1)}{x}`,
      String.raw`\url{https://example.com}`,
      String.raw`\includegraphics{https://example.com/a.png}`,
      String.raw`\htmlStyle{color:red}{x}`,
      String.raw`\htmlClass{x}{y}`,
    ]) {
      let html = "";
      try { html = render(tex); } catch { continue; }
      // The TeX itself stays in the MathML annotation, as text.
      const drawn = html.replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, "");
      expect(drawn).not.toMatch(/<a\b|<img\b|href=|src=|style="color:red"|javascript:/);
    }
  });

  it("bounds a runaway macro and an oversized rule", () => {
    expect(() => render(String.raw`\def\a{\a\a}\a`)).toThrow();
    const rule = render(String.raw`\rule{1000em}{1000em}`).replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, "");
    expect(rule).not.toContain("1000em");
    expect(rule).toContain("20em");
  });

  it("keeps a \\gdef in one formula out of the next", () => {
    render(String.raw`\gdef\foo{42}\foo`);
    expect(() => render(String.raw`\foo`)).toThrow();
  });
});
