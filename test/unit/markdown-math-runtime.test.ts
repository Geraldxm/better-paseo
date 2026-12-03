/**
 * The web KaTeX runtime: one fetch, the global cache across bundle
 * evaluations (keyed by `KATEX_VERSION`), retries, the `<style>` element,
 * the render cache and its limits, and nothing at all off web.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => import("./helpers/rn-mock"));

const { KATEX_ASSETS } = await import("../../server/katex-assets");
const { KATEX_VERSION } = await import("../../shared/katex-version");
const runtime = await import("../../client/components/markdown/math/runtime");

const setOS = (os: string) => { (globalThis as { __rnMockOS?: string }).__rnMockOS = os; };
const flush = async () => { for (let index = 0; index < 6; index++) await Promise.resolve(); };

interface FakeElement { id: string; textContent: string; attributes: Record<string, string>; removed: boolean;
  setAttribute(name: string, value: string): void; getAttribute(name: string): string | null; remove(): void }

/** Just what the runtime touches: one `<head>` and elements found by id. */
function fakeDocument() {
  const elements: FakeElement[] = [];
  const doc = {
    elements,
    head: { appendChild(element: FakeElement) { elements.push(element); } },
    createElement(): FakeElement {
      return {
        id: "", textContent: "", attributes: {}, removed: false,
        setAttribute(name, value) { this.attributes[name] = value; },
        getAttribute(name) { return this.attributes[name] ?? null; },
        remove() { this.removed = true; elements.splice(elements.indexOf(this), 1); },
      };
    },
    getElementById(id: string) { return elements.find((element) => element.id === id) ?? null; },
  };
  (globalThis as { document?: unknown }).document = doc;
  return doc;
}

beforeEach(() => {
  setOS("web");
  runtime.resetMathRuntime();
  delete (globalThis as Record<string, unknown>).__betterPaseoKatex;
});

afterEach(() => {
  runtime.resetMathRuntime();
  delete (globalThis as { document?: unknown }).document;
  vi.useRealTimers();
  setOS("ios");
});

describe("loading KaTeX", () => {
  it("fetches once however many formulas ask, and installs one stylesheet", async () => {
    const doc = fakeDocument();
    const loader = vi.fn(() => Promise.resolve({ ...KATEX_ASSETS }));
    runtime.setMathLoader(loader);
    expect(runtime.katexNow()).toBeNull();
    runtime.requestKatex();
    runtime.requestKatex();
    await flush();
    runtime.requestKatex();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(runtime.katexNow()).not.toBeNull();
    expect(doc.elements).toHaveLength(1);
    expect(doc.elements[0]!.id).toBe("better-paseo-katex");
    expect(doc.elements[0]!.getAttribute("data-v")).toBe(KATEX_VERSION);
    expect(doc.elements[0]!.textContent).toContain("KaTeX_Main");
    expect(doc.elements[0]!.textContent).toContain('[data-bcmath="display"]');
  });

  it("keeps KaTeX across a bundle evaluation, but not across a KaTeX update", async () => {
    fakeDocument();
    const loader = vi.fn(() => Promise.resolve({ ...KATEX_ASSETS }));
    runtime.setMathLoader(loader);
    runtime.requestKatex();
    await flush();
    runtime.resetMathRuntime();
    runtime.setMathLoader(loader);
    expect(runtime.katexNow()).not.toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);

    const cache = (globalThis as unknown as Record<string, { version: string }>).__betterPaseoKatex!;
    cache.version = "0.0.0+old";
    runtime.resetMathRuntime();
    runtime.setMathLoader(loader);
    expect(runtime.katexNow()).toBeNull();
  });

  it("replaces an older build's stylesheet instead of adding a second", async () => {
    const doc = fakeDocument();
    const old = doc.createElement();
    old.id = "better-paseo-katex";
    old.setAttribute("data-v", "0.0.0+old");
    old.textContent = "old";
    doc.head.appendChild(old);
    runtime.setMathLoader(() => Promise.resolve({ ...KATEX_ASSETS }));
    runtime.requestKatex();
    await flush();
    expect(doc.elements).toHaveLength(1);
    expect(doc.elements[0]!.getAttribute("data-v")).toBe(KATEX_VERSION);
    expect(doc.elements[0]!.textContent).not.toBe("old");
    runtime.removeMathStyle();
    expect(doc.elements).toHaveLength(0);
    // Loaded again after the unload: the stylesheet comes back without a fetch.
    runtime.setMathLoader(() => Promise.reject(new Error("no fetch expected")));
    expect(doc.elements).toHaveLength(1);
  });

  it("tries a failed fetch again after 1, 3 and 10 seconds, then leaves formulas as source", async () => {
    vi.useFakeTimers();
    const loader = vi.fn(() => Promise.reject(new Error("offline")));
    runtime.setMathLoader(loader);
    runtime.requestKatex();
    await flush();
    expect(loader).toHaveBeenCalledTimes(1);
    for (const wait of [1_000, 3_000, 10_000]) {
      await vi.advanceTimersByTimeAsync(wait);
      await flush();
    }
    expect(loader).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loader).toHaveBeenCalledTimes(4);
    expect(runtime.katexNow()).toBeNull();
    expect(runtime.renderMath("x", false)).toBeNull();
  });

  it("treats a response without KaTeX as a failure", async () => {
    vi.useFakeTimers();
    const loader = vi.fn(() => Promise.resolve({ version: KATEX_VERSION, code: "module.exports = {}", css: "" }));
    runtime.setMathLoader(loader);
    runtime.requestKatex();
    await flush();
    expect(runtime.katexNow()).toBeNull();
  });

  it("does nothing on iOS and Android", async () => {
    for (const os of ["ios", "android"]) {
      setOS(os);
      const loader = vi.fn(() => Promise.resolve({ ...KATEX_ASSETS }));
      runtime.setMathLoader(loader);
      runtime.requestKatex();
      await flush();
      expect(loader).not.toHaveBeenCalled();
      expect(runtime.katexNow()).toBeNull();
      expect(runtime.renderMath("x", false)).toBeNull();
    }
  });
});

describe("typesetting", () => {
  beforeEach(async () => {
    runtime.setMathLoader(() => Promise.resolve({ ...KATEX_ASSETS }));
    runtime.requestKatex();
    await flush();
  });

  it("caches renders, bounded to 500", () => {
    const first = runtime.renderMath("x^2", false);
    expect(first).toMatchObject({ html: expect.stringContaining("katex") });
    expect(runtime.renderMath("x^2", false)).toBe(first);
    for (let index = 0; index < 600; index++) runtime.renderMath(`x_{${index}}`, false);
    expect(runtime.mathRenderCacheSize()).toBe(500);
  });

  it("reports a formula KaTeX cannot read, and one too long to try", () => {
    expect(runtime.renderMath("\\frac{a", false)).toMatchObject({ error: expect.stringMatching(/KaTeX/) });
    expect(runtime.renderMath("x".repeat(8001), false)).toMatchObject({ error: expect.stringContaining("8000") });
  });

  it("keeps display and inline renders apart", () => {
    const inline = runtime.renderMath("x", false) as { html: string };
    const display = runtime.renderMath("x", true) as { html: string };
    expect(inline.html).not.toContain("katex-display");
    expect(display.html).toContain("katex-display");
  });
});
