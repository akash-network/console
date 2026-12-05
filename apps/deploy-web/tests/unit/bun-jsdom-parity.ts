/**
 * bun test loads the jsdom this app declares (28), while vitest resolves the root one (20), and the unit specs are written against 20.
 * jsdom 20 resolves no `display` for elements its default stylesheet leaves out (span, label, svg...), so dom-accessibility-api
 * separates their text with a space when it computes accessible names; jsdom 28 resolves `inline` and joins them.
 * Remove once both runners share one jsdom.
 */
const resolveComputedStyle = window.getComputedStyle.bind(window);

window.getComputedStyle = (element: Element, pseudoElement?: string | null) => {
  const style = resolveComputedStyle(element, pseudoElement);

  if (style.getPropertyValue("display") === "inline" && !isDisplaySetInline(element)) {
    const getPropertyValue = style.getPropertyValue.bind(style);
    Object.defineProperty(style, "display", { value: "", configurable: true });
    Object.defineProperty(style, "getPropertyValue", {
      value: (property: string) => (property === "display" ? "" : getPropertyValue(property)),
      configurable: true
    });
  }

  return style;
};

function isDisplaySetInline(element: Element) {
  return element instanceof HTMLElement || element instanceof SVGElement ? element.style.display === "inline" : false;
}
