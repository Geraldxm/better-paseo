import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * KaTeX for typesetting a reply's formulas, read from the daemon.
 *
 * The host sends the client bundle again on every reconnect, and iOS and
 * Android never typeset (they show the TeX source), so KaTeX (its code, its
 * stylesheet and 20 faces as data URIs, about 640 KB) stays on the daemon. A
 * web client asks once, the first time a formula draws, and keeps the answer
 * on the JS global by `version` across reconnects
 * (`client/components/markdown/math/runtime.ts`).
 */
export const mathKatexRpc = defineRpc({
  // The host accepts lower-case, dotted RPC names only.
  name: "math.katex",
  input: z.object({}),
  output: z.object({ version: z.string(), code: z.string(), css: z.string() }),
});
