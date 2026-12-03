// Screenshots of the acceptance reply, typeset the way the plugin does it on
// web, under Paseo's UI font rule, in a light and a dark theme.
//
//   cd tools/vendor-katex && npm run probe      (root `npm ci` first; needs Google Chrome)
//
// What is real: the reply is split and lexed by the plugin's own lexer
// (`client/components/markdown/lex.ts`), every formula is typeset by the
// generated `server/katex-assets.ts` with the plugin's options
// (`math/config.ts`) into the span `math/math-view.tsx` draws (`data-pmono`,
// `data-bcmath`, `data-source`), the stylesheet is the one the RPC serves, the
// page carries Paseo's font rule, and copying runs `math/copy.ts`.
// What is not: the Markdown around the formulas is drawn by a small HTML
// stand-in for React Native Web, so spacing and colours only approximate the
// timeline. Checks print as JSON; the process exits 1 if one fails.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const require = createRequire(path.join(root, "package.json"));
const esbuild = require("esbuild");
const { chromium } = require("playwright-core");
const outDir = process.argv[2] ?? "/tmp/better-paseo-math-probe";
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const SAMPLE = [
  "## 公式验收 **加粗 $a$** 与 [链接 $b$](https://example.com)",
  "",
  "行内: 设 $x^2+y^2=1$, 期望 $\\mathbb{E}[X]$, 实数集 $\\mathbb{R}$, 范数 $\\lVert x\\rVert_2 \\le \\|y\\|$, 别名 \\(a+b\\).",
  "货币不应识别: 价格 $20 到 $30, costs $5. 转义: \\$100.",
  "行内代码不应识别: `echo $HOME $x$`",
  "",
  "$$",
  "\\begin{aligned} f(x) &= x^2 + 1 \\\\ g(x) &= \\frac{1}{x+1} \\end{aligned}",
  "$$",
  "",
  "\\[",
  "A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix},\\quad |x|=\\begin{cases}x & x\\ge 0\\\\ -x & x<0\\end{cases}",
  "\\]",
  "",
  "$$x^2$$ 后面接着文字, 下一段不应被吞.",
  "",
  "| 量 | 值 |",
  "|---|---|",
  "| $\\alpha$ | $\\sum_{i=1}^n i$ |",
  "",
  "- 列表项 $x_1$",
  "  1. 子项 $$y$$",
  "",
  "> 引用 $w$",
  "",
  "写错: $\\frac{a$ 与 $$\\begin{pmatrix}1$$",
  "",
  "```tex",
  "$$ 代码块里的 $x$ 不应排版 $$",
  "```",
  "",
  "",
  "$$\n" + Array.from({ length: 40 }, (_, i) => `a_{${i + 1}}x^{${i + 1}}`).join(" + ") + "\n$$",
  "",
  "超长: $$\\sum_{i=1}^{n} \\frac{\\partial^2 \\mathcal{L}(\\theta_i; x_i, y_i)}{\\partial \\theta_i^2} + \\lambda \\lVert \\theta \\rVert_2^2 + \\sum_{j=1}^{m} \\frac{1}{\\sqrt{2\\pi\\sigma_j^2}} \\exp\\left(-\\frac{(x_j-\\mu_j)^2}{2\\sigma_j^2}\\right) + \\int_0^\\infty e^{-t} t^{z-1} \\, dt + \\prod_{k=1}^{K} \\left(1 + \\frac{x_k}{k}\\right) e^{-x_k / k}$$",
].join("\n");

const entry = `
import { splitBlocks } from "./client/components/markdown/blocks";
import { lexBlock } from "./client/components/markdown/lex";
import { katexOptions } from "./client/components/markdown/math/config";
import { selectionText } from "./client/components/markdown/math/copy";
import { mathSource } from "./client/components/markdown/math/math-view-source";
import { KATEX_ASSETS } from "./server/katex-assets";
globalThis.BP = { splitBlocks, lexBlock, katexOptions, selectionText, mathSource, KATEX_ASSETS };
`;

const bundle = (await esbuild.build({
  stdin: { contents: entry, resolveDir: root, loader: "ts" },
  bundle: true, format: "iife", platform: "browser", target: "es2020", write: false, logLevel: "error",
  plugins: [{
    name: "stubs",
    setup(build) {
      build.onResolve({ filter: /^react-native$/ }, () => ({ path: "rn", namespace: "stub" }));
      build.onResolve({ filter: /math-view-source$/ }, () => ({ path: "source", namespace: "stub" }));
      build.onLoad({ filter: /^rn$/, namespace: "stub" }, () => ({ contents: "export const Platform = { OS: 'web' };", loader: "js" }));
      // `mathSource` without the React half of math-view.tsx.
      build.onLoad({ filter: /^source$/, namespace: "stub" }, () => ({ contents: "export const mathSource = (raw) => raw.replace(/\\s+$/, '');", loader: "js" }));
    },
  }],
})).outputFiles[0].text;

const THEMES = {
  light: { bg: "#ffffff", fg: "#1b1b1f", muted: "#6b6b75", code: "#f6f6f7", border: "#e2e2e6", link: "#3b6fe0" },
  dark: { bg: "#17171a", fg: "#e8e8ec", muted: "#9a9aa5", code: "#26262b", border: "#34343a", link: "#7aa2ff" },
};

const page = (theme) => `<!doctype html><html><head><meta charset="utf-8"><style>
:root { --paseo-ui-font: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif; }
:is(#root, #overlay-root) *:not([data-pmono]):not([data-pmono] *){font-family:var(--paseo-ui-font);}
body { margin: 0; background: ${theme.bg}; color: ${theme.fg}; }
#root { width: 720px; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
.t { font-size: 15px; line-height: 24px; white-space: pre-wrap; color: ${theme.fg}; }
h2.t { font-size: 20px; line-height: 28px; margin: 0; font-weight: 600; }
.code { font-family: ui-monospace, Menlo, monospace; font-size: 13px; background: ${theme.code}; border-radius: 4px; padding: 0 3px; color: ${theme.muted}; }
pre.code { padding: 10px 12px; margin: 0; white-space: pre-wrap; }
a { color: ${theme.link}; text-decoration: none; font-weight: 600; }
table { border-collapse: collapse; } td, th { border: 1px solid ${theme.border}; padding: 4px 10px; font-size: 14px; }
blockquote { margin: 0; padding-left: 12px; border-left: 3px solid ${theme.border}; color: ${theme.muted}; }
ul, ol { margin: 0; padding-left: 22px; }
.mathblock { display: flex; flex-direction: column; }
</style></head><body><div id="root"></div><script>${bundle}</script><script>
const { splitBlocks, lexBlock, katexOptions, mathSource, KATEX_ASSETS } = BP;
const m = { exports: {} };
new Function("module", "exports", KATEX_ASSETS.code)(m, m.exports);
const katex = m.exports.default ?? m.exports;
const style = document.createElement("style");
style.id = "better-paseo-katex"; style.textContent = KATEX_ASSETS.css; document.head.appendChild(style);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function formula(tex, raw, display, size) {
  const source = mathSource(raw);
  try {
    const html = katex.renderToString(tex, katexOptions(display));
    return '<span data-pmono="" data-bcmath="' + (display ? "display" : "inline") + '" data-source="' + esc(source) + '"' +
      (size ? ' style="font-size:' + size + 'px"' : "") + ">" + html + "</span>";
  } catch (error) {
    return '<span title="' + esc(String(error.message)) + '"><span class="code" data-pmono="">' + esc(source) + "</span></span>";
  }
}
function inline(tokens) {
  return (tokens || []).map((t) => {
    switch (t.type) {
      case "inlineMath": return formula(t.text, t.raw, t.display);
      case "text": return t.tokens ? inline(t.tokens) : esc(t.text);
      case "escape": return esc(t.text);
      case "codespan": return '<span class="code" data-pmono="">' + esc(t.text) + "</span>";
      case "strong": return "<b>" + inline(t.tokens) + "</b>";
      case "em": return "<i>" + inline(t.tokens) + "</i>";
      case "link": return '<a href="#">' + inline(t.tokens) + "</a>";
      case "br": return "\\n";
      default: return esc(t.raw || "");
    }
  }).join("");
}
function block(t) {
  switch (t.type) {
    case "space": return "";
    case "heading": return '<h2 class="t">' + inline(t.tokens) + "</h2>";
    case "paragraph": return '<div class="t">' + inline(t.tokens) + "</div>";
    case "math": return '<div class="mathblock" data-testid="markdown-math-block">' + formula(t.text, t.raw, true, 15) + "</div>";
    case "code": return '<pre class="code" data-pmono="">' + esc(t.text) + "</pre>";
    case "blockquote": return "<blockquote>" + t.tokens.map(block).join("") + "</blockquote>";
    case "list": return (t.ordered ? "<ol>" : "<ul>") + t.items.map((i) => '<li class="t">' + i.tokens.map((c) => c.type === "text" ? inline(c.tokens) : block(c)).join("") + "</li>").join("") + (t.ordered ? "</ol>" : "</ul>");
    case "table": return "<table><tr>" + t.header.map((c) => '<th class="t">' + inline(c.tokens) + "</th>").join("") + "</tr>" +
      t.rows.map((r) => "<tr>" + r.map((c) => '<td class="t">' + inline(c.tokens) + "</td>").join("") + "</tr>").join("") + "</table>";
    default: return '<div class="t">' + esc(t.raw) + "</div>";
  }
}
document.getElementById("root").innerHTML = splitBlocks(${JSON.stringify(SAMPLE)}).map((raw) => lexBlock(raw).map(block).join("")).join("");
</script></body></html>`;

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const report = {};
let failed = false;
const check = (name, ok, detail) => { report[name] = { ok, ...(detail === undefined ? {} : { detail }) }; if (!ok) failed = true; };

for (const [name, theme] of Object.entries(THEMES)) {
  const html = page(theme);
  writeFileSync(path.join(outDir, `${name}.html`), html);
  const tab = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  tab.on("pageerror", (error) => errors.push(String(error)));
  tab.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  const requests = [];
  tab.on("request", (request) => { if (!request.url().startsWith("file:") && !request.url().startsWith("data:")) requests.push(request.url()); });
  await tab.goto(`file://${path.join(outDir, `${name}.html`)}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: true });
  if (name !== "light") { check(`${name}: no page errors`, errors.length === 0, errors); await tab.close(); continue; }

  const facts = await tab.evaluate(() => {
    const family = (el) => el ? getComputedStyle(el).fontFamily : null;
    const spans = [...document.querySelectorAll("[data-bcmath]")];
    const mathbb = document.querySelector(".mathbb");
    const norm = [...document.querySelectorAll(".katex-html *")].find((el) => el.childElementCount === 0 && el.textContent === "∥");
    const displays = [...document.querySelectorAll('[data-testid="markdown-math-block"] [data-bcmath="display"]')].map((span) => {
      const box = span.getBoundingClientRect();
      const base = span.querySelector(".katex-html").getBoundingClientRect();
      return { center: (base.left + base.right) / 2 - (box.left + box.right) / 2, overflow: span.scrollWidth > span.clientWidth };
    });
    const longOne = [...document.querySelectorAll('[data-bcmath="display"]')].find((span) => span.scrollWidth > span.clientWidth);
    const text = document.getElementById("root").innerText;
    return {
      sources: spans.map((span) => span.getAttribute("data-source")),
      mathbbFont: family(mathbb), normFont: family(norm),
      fontsLoaded: ["KaTeX_Main", "KaTeX_AMS", "KaTeX_Math", "KaTeX_Size1"].map((face) => [face, document.fonts.check("16px " + face)]),
      displays,
      longScrolls: Boolean(longOne && longOne.scrollWidth > longOne.clientWidth && getComputedStyle(longOne).overflowX === "auto"),
      text,
      styles: document.querySelectorAll("#better-paseo-katex").length,
    };
  });
  check("formulas typeset", facts.sources.length === 17, facts.sources);
  check("mathbb uses KaTeX_AMS", /KaTeX_AMS/.test(facts.mathbbFont ?? ""), facts.mathbbFont);
  check("lVert is KaTeX_Main's parallel sign", /KaTeX_Main/.test(facts.normFont ?? ""), facts.normFont);
  check("KaTeX faces loaded", facts.fontsLoaded.every(([, ok]) => ok), facts.fontsLoaded);
  check("short display formulas centred within 2px", facts.displays.filter((d) => !d.overflow).every((d) => Math.abs(d.center) <= 2), facts.displays);
  check("a long display formula scrolls sideways", facts.longScrolls);
  check("prices, escapes and code stay text", ["价格 $20 到 $30", "costs $5.", "$100", "echo $HOME $x$", "$$ 代码块里的 $x$ 不应排版 $$"].every((s) => facts.text.includes(s)));
  check("malformed formulas show their source", facts.text.includes("$\\frac{a$") && facts.text.includes("$$\\begin{pmatrix}1$$"));
  check("one stylesheet", facts.styles === 1);
  check("no page errors", errors.length === 0, errors);
  check("no network requests (fonts are inline)", requests.length === 0, requests);

  // Copy: a selection from the start of the inline line to after its third formula.
  const copied = await tab.evaluate(() => {
    const line = [...document.querySelectorAll(".t")].find((el) => el.textContent.startsWith("行内"));
    const formulas = line.querySelectorAll("[data-bcmath]");
    const range = document.createRange();
    range.setStart(line.firstChild, 0);
    // End inside the third formula: the copy takes it whole.
    const inside = formulas[2].querySelector(".katex-html");
    range.setEnd(inside, 1);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const across = BP.selectionText(selection);
    // Two paragraphs, one formula in each.
    const blocks = [...document.querySelectorAll('[data-testid="markdown-math-block"]')];
    const two = document.createRange();
    two.setStartBefore(line);
    two.setEndAfter(blocks[0]);
    selection.removeAllRanges();
    selection.addRange(two);
    const multi = BP.selectionText(selection);
    return { across, multi };
  });
  check("copy across formulas gives their source", copied.across === "行内: 设 $x^2+y^2=1$, 期望 $\\mathbb{E}[X]$, 实数集 $\\mathbb{R}$", copied.across);
  check("copy keeps paragraph breaks and block delimiters",
    copied.multi.includes("$\\lVert x\\rVert_2 \\le \\|y\\|$") && copied.multi.includes("\n") && copied.multi.includes("$$\n\\begin{aligned}"), copied.multi);
  await tab.close();
}
await browser.close();
writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
console.log(`screenshots: ${path.join(outDir, "light.png")} ${path.join(outDir, "dark.png")}`);
process.exitCode = failed ? 1 : 0;
