/**
 * Formula typesetting switches and KaTeX's options.
 *
 * `MATH_TYPESETTING` is the one place to turn typesetting off: every formula
 * then draws as its TeX source, as on iOS and Android. Recognition (the
 * `math` and `inlineMath` tokens) stays on either way, so a `$` keeps the
 * meaning it has with typesetting on.
 */
export const MATH_TYPESETTING = true;

/** A formula longer than this is drawn as its source, never typeset. */
export const MATH_SOURCE_LIMIT = 8000;

/** Display formulas: false centres them (KaTeX's default), true sets them flush left. */
export const MATH_FLEQN = false;

export interface KatexRenderOptions {
  displayMode: boolean;
  output: "htmlAndMathml";
  throwOnError: true;
  trust: false;
  strict: "ignore";
  maxExpand: number;
  maxSize: number;
  fleqn: boolean;
  macros: Record<string, string>;
}

/**
 * The options of one render. Assistant text is untrusted: `trust: false`
 * keeps `\href`, `\url`, `\includegraphics` and the `\html*` commands off,
 * `maxExpand` and `maxSize` bound a runaway macro or rule, and every render
 * gets its own `macros`, so a `\gdef` in one formula never reaches another.
 * `throwOnError` makes a formula KaTeX cannot read fail as a whole, so the
 * caller draws its source instead of KaTeX's red error text.
 */
export function katexOptions(display: boolean): KatexRenderOptions {
  return {
    displayMode: display,
    output: "htmlAndMathml",
    throwOnError: true,
    trust: false,
    strict: "ignore",
    maxExpand: 1000,
    maxSize: 20,
    fleqn: MATH_FLEQN,
    macros: {},
  };
}
