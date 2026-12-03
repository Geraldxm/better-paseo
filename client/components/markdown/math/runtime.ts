/**
 * KaTeX on web and desktop: fetched from the plugin server once, kept for the
 * page, and used to typeset formulas synchronously as they draw.
 *
 * The plugin server holds KaTeX (`server/katex-assets.ts`, the `math.katex`
 * RPC); it is not in the client bundle (`tools/vendor-katex/README.md`). The
 * first formula a web reader meets asks for it (`requestKatex`); until it
 * arrives, and if it never does, formulas draw as their source. Once here,
 * the code is evaluated with `new Function`, its stylesheet (fonts inlined)
 * (with the plugin's own rules for its formula spans, `tools/vendor-katex`)
 * goes into one `<style>` element, and every formula component that was
 * waiting draws again: only those leaves, never the finished blocks around
 * them.
 *
 * The host evaluates the bundle again on every reconnect, which drops module
 * state; the evaluated KaTeX is kept on the JS global by version, so a new
 * evaluation typesets at once without asking again. A plugin update that
 * changes KaTeX changes `KATEX_VERSION`, so the old copy is not reused.
 *
 * iOS and Android never fetch, evaluate or subscribe: every export is inert
 * there.
 */
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { KATEX_VERSION } from "../../../../shared/katex-version";
import { katexOptions, MATH_SOURCE_LIMIT, MATH_TYPESETTING } from "./config";

export interface KatexAssets {
  version: string;
  code: string;
  css: string;
}

interface KatexApi {
  renderToString(tex: string, options: object): string;
}

export type MathLoader = () => Promise<KatexAssets>;

/** A formula typeset, or why it could not be. */
export type MathRender = { html: string } | { error: string };

const CACHE_KEY = "__betterPaseoKatex";
const STYLE_ID = "better-paseo-katex";
const RETRY_MS = [1_000, 3_000, 10_000];
const RENDER_LIMIT = 500;

type CacheHolder = { [CACHE_KEY]?: { version: string; api: KatexApi; css: string } };

let loader: MathLoader | null = null;
let katex: KatexApi | null = null;
let loading = false;
let failures = 0;
let retry: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const rendered = new Map<string, MathRender>();

function active(): boolean {
  return Platform.OS === "web" && MATH_TYPESETTING;
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function installStyle(version: string, css: string): void {
  if (typeof document === "undefined" || !document.head) return;
  const existing = document.getElementById(STYLE_ID);
  if (existing && existing.getAttribute("data-v") === version) return;
  const style = existing ?? document.createElement("style");
  style.id = STYLE_ID;
  style.setAttribute("data-v", version);
  style.textContent = css;
  if (!existing) document.head.appendChild(style);
}

/** The KaTeX a previous evaluation of the bundle loaded, if it is this build's. */
function cached(): KatexApi | null {
  const entry = (globalThis as CacheHolder)[CACHE_KEY];
  if (!entry || entry.version !== KATEX_VERSION) return null;
  installStyle(entry.version, entry.css);
  return entry.api;
}

function evaluate(assets: KatexAssets): KatexApi {
  const module = { exports: {} as Record<string, unknown> };
  // A source URL names the code in stack traces (Paseo's plugin error handling reads them).
  new Function("module", "exports", `${assets.code}\n//# sourceURL=better-paseo-katex.js`)(module, module.exports);
  const api = ((module.exports as { default?: unknown }).default ?? module.exports) as Partial<KatexApi>;
  if (typeof api.renderToString !== "function") throw new Error("math.katex");
  return api as KatexApi;
}

/** Sets how KaTeX is fetched (`contribute` passes the RPC); null on unload. */
export function setMathLoader(next: MathLoader | null): void {
  loader = next;
  failures = 0;
  if (retry !== null) { clearTimeout(retry); retry = null; }
  if (next === null) loading = false;
  // Loaded again after an unload that removed the stylesheet.
  else if (katex !== null) {
    const entry = (globalThis as CacheHolder)[CACHE_KEY];
    if (entry) installStyle(entry.version, entry.css);
  }
}

/** The KaTeX ready to use now, or null. */
export function katexNow(): KatexApi | null {
  if (!active()) return null;
  if (katex === null) {
    katex = cached();
    if (katex !== null) rendered.clear();
  }
  return katex;
}

/** Asks the plugin server for KaTeX, once; a failure is tried again a few times, then left. */
export function requestKatex(): void {
  if (!active() || katexNow() !== null || loading || retry !== null || loader === null) return;
  const from = loader;
  loading = true;
  Promise.resolve()
    .then(from)
    .then((assets) => {
      if (from !== loader) return;
      const api = evaluate(assets);
      (globalThis as CacheHolder)[CACHE_KEY] = { version: assets.version, api, css: assets.css };
      installStyle(assets.version, assets.css);
      katex = api;
      rendered.clear();
      failures = 0;
      notify();
    })
    .catch(() => {
      if (from !== loader) return;
      const wait = RETRY_MS[failures];
      failures += 1;
      if (wait !== undefined) {
        retry = setTimeout(() => { retry = null; requestKatex(); }, wait);
      }
    })
    .finally(() => {
      if (from === loader) loading = false;
    });
}

function subscribe(listener: () => void): () => void {
  if (!active()) return () => {};
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * KaTeX for a formula component: null until it is ready (always on iOS and
 * Android). Asks for it the first time a formula mounts.
 */
export function useKatex(): KatexApi | null {
  const api = useSyncExternalStore(subscribe, katexNow, katexNow);
  useEffect(() => {
    if (api === null) requestKatex();
  }, [api]);
  return api;
}

/**
 * One formula typeset, from a cache of the last 500. Null while KaTeX is not
 * ready; an error for a formula KaTeX cannot read or one too long to try.
 */
export function renderMath(tex: string, display: boolean): MathRender | null {
  const api = katexNow();
  if (api === null) return null;
  const key = (display ? "1" : "0") + tex;
  const hit = rendered.get(key);
  if (hit !== undefined) {
    rendered.delete(key);
    rendered.set(key, hit);
    return hit;
  }
  let result: MathRender;
  if (tex.length > MATH_SOURCE_LIMIT) {
    result = { error: `> ${MATH_SOURCE_LIMIT} characters` };
  } else {
    try {
      result = { html: api.renderToString(tex, katexOptions(display)) };
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  rendered.set(key, result);
  while (rendered.size > RENDER_LIMIT) {
    const oldest = rendered.keys().next().value;
    if (oldest === undefined) break;
    rendered.delete(oldest);
  }
  return result;
}

/** Test seam: forgets the loaded KaTeX, the renders and any pending retry (not the global cache). */
export function resetMathRuntime(): void {
  setMathLoader(null);
  katex = null;
  loading = false;
  rendered.clear();
  listeners.clear();
}

/** Test seam: how many renders are cached. */
export function mathRenderCacheSize(): number {
  return rendered.size;
}

/** Removes the stylesheet (plugin unload). */
export function removeMathStyle(): void {
  if (typeof document === "undefined") return;
  document.getElementById(STYLE_ID)?.remove();
}
