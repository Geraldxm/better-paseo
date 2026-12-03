/**
 * A formula as drawn: typeset by KaTeX on web and desktop, its TeX source
 * (delimiters included) on the code face everywhere else, and wherever KaTeX
 * is not ready yet, cannot read the formula, or the block is still streaming.
 *
 * Web output is KaTeX's HTML (and MathML for assistive technology) in a plain
 * DOM span. The span carries `data-pmono`, Paseo's own opt-out from its UI
 * font rule (`host-font-escape.ts`): without it that rule replaces KaTeX's
 * faces, which drew `\mathbb{E}` as an italic E and `\lVert` as `//`.
 * `data-bcmath` marks it (`display` or `inline`) for the plugin's rules, and
 * `data-source` keeps what the author wrote for copying (`copy.ts`).
 */
import React from "react";
import { View } from "react-native";
import { ProseSpan } from "../../../ui/prose-text";
import { codeSurface } from "../../host-font-escape";
import type { RenderContext } from "../render/context";
import { MarkdownProse } from "../render/prose";
import type { InlineMathToken, MathToken } from "./tokens";
import { renderMath, useKatex, type MathRender } from "./runtime";

/** The source a formula falls back to: what the author wrote, delimiters included. */
export function mathSource(raw: string): string {
  return raw.replace(/\s+$/, "");
}

interface TypesetProps {
  html: string;
  source: string;
  display: boolean;
  style?: Record<string, string | number>;
}

function Typeset({ html, source, display, style }: TypesetProps) {
  const props: Record<string, unknown> = {
    "data-pmono": "",
    "data-bcmath": display ? "display" : "inline",
    "data-source": source,
    dangerouslySetInnerHTML: { __html: html },
  };
  if (style) props.style = style;
  return React.createElement("span", props);
}

// Null off web: `renderMath` only typesets where KaTeX loaded (`runtime.ts`).
function typeset(api: unknown, tex: string, display: boolean): MathRender | null {
  return api === null ? null : renderMath(tex, display);
}

/** An error's message as the source's tooltip (web only). */
function withError(render: MathRender | null, node: React.ReactNode): React.ReactNode {
  if (render === null || !("error" in render)) return node;
  return React.createElement("span", { title: render.error }, node);
}

/** An inline formula, inside a run of prose (a `Text`). */
export function MathInline({ token, context, inBold = false }: { token: InlineMathToken; context: RenderContext; inBold?: boolean }) {
  const api = useKatex();
  const render = typeset(api, token.text, token.display);
  const source = mathSource(token.raw);
  if (render !== null && "html" in render) {
    return <Typeset html={render.html} source={source} display={token.display} />;
  }
  const style = inBold ? context.styles.codeSpanBold : context.styles.codeSpan;
  return withError(render, <ProseSpan selectable {...(codeSurface as object)} style={style}>{source}</ProseSpan>) as React.ReactElement;
}

/** A block formula, on lines of its own. */
export function MathBlock({ token, context }: { token: MathToken; context: RenderContext }) {
  const api = useKatex();
  // A formula still being written is drawn as source: half of one cannot be typeset.
  const render = token.closed ? typeset(api, token.text, true) : null;
  const source = mathSource(token.raw);
  if (render !== null && "html" in render) {
    const { styles, metrics } = context;
    return (
      <View testID="markdown-math-block">
        <Typeset html={render.html} source={source} display
          style={{ fontSize: metrics.bodySize, color: String(styles.paragraph.color ?? context.tokens.foreground) }} />
      </View>
    );
  }
  return withError(render,
    <MarkdownProse context={context} {...(codeSurface as object)} style={context.styles.plain} text={source} />) as React.ReactElement;
}
