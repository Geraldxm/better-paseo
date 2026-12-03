/**
 * Copy hooks for typeset formulas. The DOM path (a selection across formulas
 * comes out with their source) runs in a real browser in
 * `tools/vendor-katex/visual-probe.mjs`; here, what must never change:
 * a selection without formulas, and every platform but web, are left alone.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const rn = await import("./helpers/rn-mock");
  return { Icon: () => null, TextInput: rn.TextInput, ScrollView: rn.ScrollView, Modal: rn.View,
    copyText: () => Promise.resolve(true), useToast: () => ({ show() {}, error() {}, success() {} }) };
});
const { installMathCopy, selectionText } = await import("../../client/components/markdown/math/copy");
const { blockSelectionText } = await import("../../client/components/markdown/render/block-selection");
const { lexBlock } = await import("../../client/components/markdown/lex");
const { inlineText } = await import("../../client/components/markdown/render/inline-text");

const setOS = (os: string) => { (globalThis as { __rnMockOS?: string }).__rnMockOS = os; };

/** A selection inside one element that holds no formula. */
function plainSelection(text: string) {
  const element = { nodeType: 1, closest: () => null, querySelector: () => null, parentElement: null };
  const range = { startContainer: element, endContainer: element, commonAncestorContainer: element, cloneRange() { return this; } };
  return { rangeCount: 1, isCollapsed: false, getRangeAt: () => range, toString: () => text } as unknown as Selection;
}

afterEach(() => {
  setOS("ios");
  delete (globalThis as { document?: unknown }).document;
});

describe("copying formulas", () => {
  it("copies a block and a paragraph with their delimiters, so a paste is a formula again", () => {
    expect(blockSelectionText(lexBlock("$$\nE=mc^2\n$$\n\n"))).toBe("$$\nE=mc^2\n$$");
    expect(blockSelectionText(lexBlock("\\[\nx\n\\]"))).toBe("\\[\nx\n\\]");
    const paragraph = lexBlock("设 $x^2$ 与 \\(y\\)")[0] as unknown as { tokens: never };
    expect(inlineText(paragraph.tokens)).toBe("设 $x^2$ 与 \\(y\\)");
  });

  it("leaves a selection without formulas to the browser", () => {
    setOS("web");
    expect(selectionText(plainSelection("plain text"))).toBe("plain text");
    const empty = { rangeCount: 0, isCollapsed: true, toString: () => "" } as unknown as Selection;
    expect(selectionText(empty)).toBe("");
  });

  it("listens for copy on web only, and removes the listener", () => {
    const added: string[] = [];
    const removed: string[] = [];
    (globalThis as { document?: unknown }).document = {
      addEventListener: (type: string) => added.push(type),
      removeEventListener: (type: string) => removed.push(type),
    };
    setOS("ios");
    installMathCopy()();
    expect(added).toEqual([]);
    setOS("web");
    const remove = installMathCopy();
    expect(added).toEqual(["copy"]);
    remove();
    expect(removed).toEqual(["copy"]);
  });
});
