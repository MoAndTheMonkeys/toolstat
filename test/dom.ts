import { act, type ReactElement } from "react";

class Node {
  childNodes: Node[] = [];
  parentNode: Node | null = null;
  nodeValue: string | null = null;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes: Record<string, string> = {};
  style = { setProperty() {}, removeProperty() {} };
  clientWidth = 0;
  clientHeight = 0;
  options: Node[] = [];
  dataset: Record<string, string> = { motion: "reduced" };
  constructor(public nodeType: number, public nodeName: string, public ownerDocument: Doc) {}
  get tagName() { return this.nodeName; }
  get firstChild(): Node | null { return this.childNodes[0] ?? null; }
  get lastChild(): Node | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): Node | null { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) + 1] ?? null : null; }
  appendChild(c: Node) { return this.insertBefore(c, null); }
  insertBefore(c: Node, ref: Node | null) { c.parentNode?.removeChild(c); this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, c); c.parentNode = this; return c; }
  removeChild(c: Node) { this.childNodes.splice(this.childNodes.indexOf(c), 1); c.parentNode = null; return c; }
  setAttribute(k: string, v: unknown) { this.attributes[k] = String(v); }
  setAttributeNS(_: string, k: string, v: unknown) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  getAttribute(k: string) { return this.attributes[k] ?? null; }
  addEventListener() {}
  removeEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  get textContent(): string { return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(t: string) { this.childNodes = []; if (t) this.appendChild(this.ownerDocument.createTextNode(t)); }
}
class Doc extends Node {
  documentElement: Node; body: Node; activeElement: Node;
  constructor() { super(9, "#document", null as unknown as Doc); this.ownerDocument = this; this.documentElement = this.createElement("html"); this.body = this.createElement("body"); this.activeElement = this.body; }
  createElement(t: string) { return new Node(1, t.toUpperCase(), this); }
  createElementNS(ns: string, t: string) { const n = new Node(1, t, this); n.namespaceURI = ns; return n; }
  createTextNode(t: string) { const n = new Node(3, "#text", this); n.nodeValue = t; return n; }
}

const g = globalThis as Record<string, unknown>;
g.document = new Doc();
g.window = Object.assign(globalThis, { toolstat: {} });
g.HTMLIFrameElement = class {};
g.HTMLElement = Node;
g.ResizeObserver = class { observe() {} disconnect() {} };
g.getSelection = () => null;
g.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import("react-dom/client");

export function mount() {
  const el = (g.document as Doc).createElement("div");
  const root = createRoot(el as unknown as Element);
  return { el, render: (node: ReactElement) => act(async () => root.render(node)), unmount: () => act(async () => root.unmount()) };
}
