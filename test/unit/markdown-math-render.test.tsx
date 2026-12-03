/**
 * Formulas drawn by the real `MarkdownView` over the react-native stand-in:
 * typeset on web once KaTeX (the vendored build, as the server serves it)
 * has loaded, TeX source with its delimiters until then and on iOS and
 * Android, and the Markdown around a formula unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("./helpers/rn-mock");
  return {
    Icon: (props: Record<string, unknown>) => React.createElement("Icon", props),
    TextInput: rn.TextInput,
    ScrollView: rn.ScrollView,
    Modal: rn.View,
    copyText: () => Promise.resolve(true),
    useToast: () => ({ show() {}, error() {}, success() {} }),
  };
});
const stablePaseo = vi.hoisted(() => ({}));
const stableRpc = vi.hoisted(() => () => Promise.resolve(null));
vi.mock("@getpaseo/plugin/client", () => ({
  useAgent: () => undefined,
  useWorkspace: () => undefined,
  useRpc: () => stableRpc,
  usePaseo: () => stablePaseo,
  useSettings: () => ({ data: undefined, status: "loading" }),
}));

await import("./helpers/quiet-renderer");
const TestRenderer = (await import("react-test-renderer")).default;
const { act } = await import("react-test-renderer");
type Instance = import("react-test-renderer").ReactTestInstance;
const { buildThemeTokens } = await import("../../client/components/theme-tokens");
const { MarkdownView } = await import("../../client/components/markdown/markdown-view");
const { enablePerf, perfSnapshot, resetPerf, disablePerf } = await import("../../client/debug/perf");
const { KATEX_ASSETS } = await import("../../server/katex-assets");
const runtime = await import("../../client/components/markdown/math/runtime");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tokens = buildThemeTokens({
  surface0: "#ffffff", surface1: "#f6f6f7", surface2: "#ececee", border: "#e2e2e6",
  foreground: "#1b1b1f", foregroundMuted: "#6b6b75", accent: "#3b6fe0",
  accentForeground: "#ffffff", statusSuccess: "#1f8a5b", statusWarning: "#a36a00", statusDanger: "#d23c3c",
});

const setOS = (os: string) => { (globalThis as { __rnMockOS?: string }).__rnMockOS = os; };
const loader = vi.fn(() => Promise.resolve({ ...KATEX_ASSETS }));

function view(text: string, streaming = false) {
  return React.createElement(MarkdownView, { text, tokens, variant: "document", streaming, blockSelection: false });
}

function mount(text: string, streaming = false) {
  let renderer!: ReturnType<typeof TestRenderer.create>;
  act(() => { renderer = TestRenderer.create(view(text, streaming)); });
  return renderer;
}

/** KaTeX arrives: the loader's promise and the re-render it causes. */
async function settle() {
  await act(async () => { for (let index = 0; index < 5; index++) await Promise.resolve(); });
}

const typeset = (root: Instance) => root.findAll((node) => node.type === "span" && node.props["data-bcmath"] !== undefined);
const textOf = (root: Instance): string => root.findAll((node) => typeof node.type === "string" && node.type !== "span")
  .flatMap((node) => node.children.filter((child): child is string => typeof child === "string")).join("");

beforeEach(() => {
  runtime.resetMathRuntime();
  delete (globalThis as Record<string, unknown>).__betterPaseoKatex;
  loader.mockClear();
  runtime.setMathLoader(loader);
});

afterEach(() => {
  runtime.resetMathRuntime();
  setOS("ios");
});

describe("formulas on web", () => {
  beforeEach(() => setOS("web"));

  it("draw as source until KaTeX arrives, asking for it once, then typeset", async () => {
    const renderer = mount("设 $x^2$ 与 \\(a+b\\)\n\n$$\n\\mathbb{E}[X]\n$$\n");
    expect(typeset(renderer.root)).toHaveLength(0);
    expect(textOf(renderer.root)).toContain("$x^2$");
    expect(textOf(renderer.root)).toContain("\\(a+b\\)");
    expect(textOf(renderer.root)).toContain("$$\n\\mathbb{E}[X]\n$$");
    await settle();
    expect(loader).toHaveBeenCalledTimes(1);
    const spans = typeset(renderer.root);
    expect(spans.map((span) => span.props["data-bcmath"])).toEqual(["inline", "inline", "display"]);
    for (const span of spans) {
      expect(span.props["data-pmono"]).toBe("");
      expect(span.props.dangerouslySetInnerHTML.__html).toContain("katex");
    }
    expect(spans.map((span) => span.props["data-source"])).toEqual(["$x^2$", "\\(a+b\\)", "$$\n\\mathbb{E}[X]\n$$"]);
    expect(spans[2]!.props["data-source"]).toBe("$$\n\\mathbb{E}[X]\n$$");
    expect(spans[2]!.props.dangerouslySetInnerHTML.__html).toContain("mathbb");
    expect(renderer.root.findAll((node) => (node.type as unknown) === "View" && node.props.testID === "markdown-math-block")).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it("re-renders only the formulas when KaTeX arrives, never the blocks around them", async () => {
    enablePerf();
    resetPerf();
    const renderer = mount("one $a$\n\ntwo\n\n$$\nb\n$$\n\nthree $c$");
    const blockRenders = perfSnapshot().counters["md.blockRender"] ?? 0;
    await settle();
    expect(typeset(renderer.root)).toHaveLength(3);
    expect(perfSnapshot().counters["md.blockRender"] ?? 0).toBe(blockRenders);
    expect(perfSnapshot().counters["md.finalRerender"] ?? 0).toBe(0);
    disablePerf();
    act(() => renderer.unmount());
  });

  it("draws a formula KaTeX cannot read as its source, with the reason, beside good ones", async () => {
    const renderer = mount("bad $\\frac{a$ good $b$\n\n$$\\begin{pmatrix}1$$\n");
    await settle();
    expect(typeset(renderer.root).map((span) => span.props["data-source"])).toEqual(["$b$"]);
    const errors = renderer.root.findAll((node) => node.type === "span" && node.props.title !== undefined);
    expect(errors).toHaveLength(2);
    expect(String(errors[0]!.props.title)).toMatch(/KaTeX|parse/i);
    expect(textOf(renderer.root)).toContain("$\\frac{a$");
    expect(textOf(renderer.root)).toContain("$$\\begin{pmatrix}1$$");
    act(() => renderer.unmount());
  });

  it("keeps bold, links, tables, lists, headings and quotes around formulas", async () => {
    const text = [
      "## 标题 $z$", "",
      "**粗体 $a$** 与 [链接 $b$](https://example.com)", "",
      "| 量 | 值 |", "|---|---|", "| $\\alpha$ | $\\sum_{i=1}^n i$ |", "",
      "- 项 $x$", "  1. 子项 $$y$$", "",
      "> 引 $w$", "",
      "价格 $20 到 $30, `echo $HOME`", "",
      "```tex", "$$x$$", "```", "",
    ].join("\n");
    const renderer = mount(text);
    await settle();
    expect(typeset(renderer.root).map((span) => span.props["data-source"])).toEqual(["$z$", "$a$", "$b$", "$\\alpha$", "$\\sum_{i=1}^n i$", "$x$", "$$y$$", "$w$"]);
    expect(renderer.root.findAll((node) => (node.type as unknown) === "View" && node.props.testID === "markdown-table-frame")).toHaveLength(1);
    const all = textOf(renderer.root);
    expect(all).toContain("粗体");
    expect(all).toContain("链接");
    expect(all).toContain("价格 $20 到 $30");
    expect(all).toContain("echo $HOME");
    expect(all).toContain("$$x$$");
    act(() => renderer.unmount());
  });

  it("leaves a block formula that is still streaming as source, and typesets it once closed", async () => {
    const renderer = mount("说明:\n\n$$\n\\frac{a}{b}", true);
    await settle();
    expect(typeset(renderer.root)).toHaveLength(0);
    expect(textOf(renderer.root)).toContain("$$\n\\frac{a}{b}");
    act(() => renderer.update(view("说明:\n\n$$\n\\frac{a}{b}\n$$\n\n结束", false)));
    expect(typeset(renderer.root).map((span) => span.props["data-source"])).toEqual(["$$\n\\frac{a}{b}\n$$"]);
    act(() => renderer.unmount());
  });

  it("in a finished reply, an unclosed `$$` is text and the Markdown after it renders", async () => {
    const renderer = mount("$$\na\n\n**后文**");
    await settle();
    expect(typeset(renderer.root)).toHaveLength(0);
    const strong = renderer.root.findAll((node) => typeof node.type === "string" && node.children.includes("后文"));
    expect(strong.length).toBeGreaterThan(0);
    expect(textOf(renderer.root)).not.toContain("**后文**");
    act(() => renderer.unmount());
  });

  it("does not ask again for KaTeX a previous evaluation of the bundle loaded", async () => {
    const first = mount("a $x$");
    await settle();
    act(() => first.unmount());
    // A reconnect evaluates the bundle again: module state is gone, the global stays.
    runtime.resetMathRuntime();
    runtime.setMathLoader(loader);
    loader.mockClear();
    const second = mount("b $y$");
    expect(typeset(second.root)).toHaveLength(1);
    await settle();
    expect(loader).not.toHaveBeenCalled();
    act(() => second.unmount());
  });
});

describe("formulas on iOS and Android", () => {
  it("iOS: native prose carries the source as code, and nothing is fetched", async () => {
    setOS("ios");
    const renderer = mount("设 $x^2$ 为圆\n\n$$\nE=mc^2\n$$\n");
    await settle();
    const native = renderer.root.findAll((node) => (node.type as unknown) === "EnrichedMarkdownText");
    const markdown = native.map((node) => String(node.props.markdown)).join("\n");
    expect(markdown).toContain("`$x^2$`");
    // The block formula keeps its delimiters (escaped for the native parser, which reads `$` as text).
    expect(markdown).toContain("$$\nE=mc^2\n$$");
    expect(typeset(renderer.root)).toHaveLength(0);
    expect(loader).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("iOS while streaming and Android: the source on the code face, nothing fetched", async () => {
    for (const [os, streaming] of [["ios", true], ["android", false]] as const) {
      setOS(os);
      const renderer = mount("设 $x^2$ 为圆 \\(y\\)", streaming);
      await settle();
      expect(textOf(renderer.root)).toContain("$x^2$");
      expect(textOf(renderer.root)).toContain("\\(y\\)");
      expect(typeset(renderer.root)).toHaveLength(0);
      act(() => renderer.unmount());
    }
    expect(loader).not.toHaveBeenCalled();
  });
});
