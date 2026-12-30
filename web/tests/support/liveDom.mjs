// A document just complete enough for react-dom/client: tests can mount real
// components, let stores and queries update them, and count actual re-renders.
// It has no layout and no CSS; use a browser for those.

class FakeNode extends EventTarget {
  childNodes = [];
  parentNode = null;
  constructor(ownerDocument, nodeType, nodeName) {
    super();
    Object.assign(this, { ownerDocument, nodeType, nodeName });
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get isConnected() { return this.nodeType === 9 || (this.parentNode?.isConnected ?? false); }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get textContent() { return this.childNodes.map((node) => node.textContent).join(""); }
  set textContent(value) {
    this.childNodes = [];
    if (value !== "") this.appendChild(this.ownerDocument.createTextNode(value));
  }
  contains(node) {
    for (let current = node; current; current = current.parentNode) if (current === this) return true;
    return false;
  }
  insertBefore(node, before) {
    node.parentNode?.removeChild(node);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return node;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index < 0) throw new Error(`${node.nodeName} is not a child of ${this.nodeName}`);
    this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }
}

class FakeText extends FakeNode {
  constructor(ownerDocument, value) {
    super(ownerDocument, 3, "#text");
    this.nodeValue = value;
  }
  get textContent() { return this.nodeValue; }
  set textContent(value) { this.nodeValue = value; }
}

class FakeElement extends FakeNode {
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map();
  dataset = {};
  style = { setProperty() {}, removeProperty() {} };
  constructor(ownerDocument, tag) {
    super(ownerDocument, 1, tag.toUpperCase());
    this.tagName = this.nodeName;
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  get offsetWidth() { return 0; }
  get offsetHeight() { return 0; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  focus() { this.ownerDocument.activeElement = this; }
  /** Matches an attribute list such as `[role="menu"]` and nothing more elaborate. */
  matches(selector) {
    return selector.split(",").some((part) => {
      const attribute = /^\s*\[([\w-]+)(?:=["']([^"']*)["'])?\]\s*$/.exec(part);
      if (!attribute) return part.trim().toUpperCase() === this.tagName;
      return attribute[2] === undefined ? this.hasAttribute(attribute[1]) : this.getAttribute(attribute[1]) === attribute[2];
    });
  }
  closest(selector) {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  querySelectorAll(selector) {
    return this.childNodes.flatMap((node) => node.nodeType !== 1 ? [] : [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

function createDocument() {
  const page = new FakeNode(null, 9, "#document");
  page.createElement = (tag) => new FakeElement(page, tag);
  page.createElementNS = (namespace, tag) => Object.assign(new FakeElement(page, tag), { namespaceURI: namespace });
  page.createTextNode = (value) => new FakeText(page, value);
  page.createComment = (value) => Object.assign(new FakeText(page, value), { nodeType: 8, nodeName: "#comment" });
  page.documentElement = page.appendChild(page.createElement("html"));
  page.body = page.documentElement.appendChild(page.createElement("body"));
  page.activeElement = page.body;
  page.hidden = false;
  page.visibilityState = "visible";
  page.querySelector = (selector) => page.documentElement.querySelector(selector);
  page.querySelectorAll = (selector) => page.documentElement.querySelectorAll(selector);
  return page;
}

/** Installs `window`/`document` globals. Call before importing react-dom/client. */
export function installDom() {
  const page = createDocument();
  const view = Object.assign(new EventTarget(), {
    document: page, innerWidth: 1280, innerHeight: 800, HTMLIFrameElement: class {}, HTMLElement: FakeElement,
    setTimeout, clearTimeout, setInterval, clearInterval,
    getSelection: () => null,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    location: new URL("https://loggerythm.test/"),
  });
  view.window = view;
  const stored = new Map();
  view.localStorage ??= {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, String(value)),
    removeItem: (key) => void stored.delete(key),
  };
  page.defaultView = view;
  Object.assign(globalThis, { window: view, document: page, Element: FakeElement, HTMLElement: FakeElement, Node: FakeNode, IS_REACT_ACT_ENVIRONMENT: true });
  return page;
}

/** Fires a DOM event at `target` and at every ancestor, where React listens. */
export function fire(target, type, init = {}) {
  let defaultPrevented = false;
  for (let node = target; node; node = node.parentNode) {
    // A dispatched Event cannot travel through this tree by itself.
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { button: 0, clientX: 0, clientY: 0, ...init });
    Object.defineProperty(event, "target", { value: target });
    node.dispatchEvent(event);
    defaultPrevented ||= event.defaultPrevented;
  }
  return { defaultPrevented };
}
