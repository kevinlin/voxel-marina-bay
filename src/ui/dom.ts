// Tiny element builder. Takes the document as a parameter so UI modules run against minimal fakes in Node tests.
export type Attrs = Record<string, string | true | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    if (k === 'class') el.className = v === true ? '' : v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  if (children.length) el.append(...children);
  return el;
}
