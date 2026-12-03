# vendor-katex (dev only)

Produces `server/katex-assets.ts`: KaTeX's `dist/katex.min.js` and
`dist/katex.min.css`, with the 20 woff2 faces inlined into the stylesheet as
data URIs, as ASCII string constants. The plugin server hands them to a web
client through the `math.katex` RPC (`shared/math-rpc.ts`) the first time a
formula draws; the client evaluates the code and installs the stylesheet
(`client/components/markdown/math/runtime.ts`). KaTeX is never in the client
bundle: it holds ES classes, which the Hermes of React Native 0.81.5 rejects,
and iOS and Android show formulas as their TeX source. The generated file
carries KaTeX's MIT licence in its header, since the install removes
`licenses/`. This package is not a dependency of the plugin.

```
cd tools/vendor-katex
npm ci
npm run build      # rewrites server/katex-assets.ts
npm run probe      # optional: screenshots in /tmp/better-paseo-math-probe (needs Google Chrome)
```

To upgrade, bump `katex` in `package.json` (exact version), run `npm install`,
then `npm run build`, and run `npm test` at the repo root:
`test/unit/markdown-math-katex.test.ts` checks the generated file against the
pinned version and typesets the acceptance formulas with it.
