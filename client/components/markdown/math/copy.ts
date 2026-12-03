/**
 * Copying a selection that holds typeset formulas: each formula comes out as
 * the source its author wrote (`data-source`, delimiters included), not as
 * KaTeX's glyphs followed by its hidden MathML. Web only; a selection without
 * a formula is left to the browser.
 */
import { Platform } from "react-native";

const FORMULA = "[data-bcmath]";

function elementOf(node: Node | null): Element | null {
  return !node ? null : node.nodeType === 1 ? node as Element : node.parentElement;
}

/** The selection's first range, widened to whole formulas, if it touches one. */
function formulaRange(selection: Selection): Range | null {
  if (selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer)?.closest?.(FORMULA);
  const end = elementOf(range.endContainer)?.closest?.(FORMULA);
  if (!start && !end && !elementOf(range.commonAncestorContainer)?.querySelector?.(FORMULA)) return null;
  const wide = range.cloneRange();
  if (start) wide.setStartBefore(start);
  if (end) wide.setEndAfter(end);
  return wide;
}

/**
 * The selection's text, formulas as their source. The copy is laid out off
 * screen and read with `innerText`, so paragraphs keep their line breaks as
 * `Selection.toString()` gives them.
 */
export function selectionText(selection: Selection): string {
  const range = Platform.OS === "web" ? formulaRange(selection) : null;
  if (!range) return selection.toString();
  const doc = range.startContainer.ownerDocument!;
  const fragment = range.cloneContents();
  fragment.querySelectorAll(FORMULA).forEach((node) => node.replaceWith(doc.createTextNode(node.getAttribute("data-source") ?? "")));
  const box = doc.createElement("div");
  box.style.cssText = "position:fixed;left:-9e4px;white-space:pre-wrap";
  box.appendChild(fragment);
  doc.body.appendChild(box);
  const text = box.innerText || box.textContent || "";
  box.remove();
  return text;
}

/** Ctrl/Cmd+C on a selection with formulas copies their source. Returns the remover. */
export function installMathCopy(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};
  const onCopy = (event: ClipboardEvent) => {
    const selection = document.getSelection();
    if (!selection || !event.clipboardData || !formulaRange(selection)) return;
    event.clipboardData.setData("text/plain", selectionText(selection));
    event.preventDefault();
  };
  document.addEventListener("copy", onCopy);
  return () => document.removeEventListener("copy", onCopy);
}
