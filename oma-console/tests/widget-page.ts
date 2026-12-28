/** A chat card's widget as a chat app runs it, on just enough of a page to read and press what it draws. */

import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";

import { widgetHtml, widgetSource, type WidgetName } from "../lib/server/mcp/apps";

const noop = () => {};

class PageNode {
  children: PageNode[] = []; attributes = new Map<string, string>(); listeners = new Map<string, (event: unknown) => void>();
  nodeType = 1; style = { setProperty: noop }; classList = { add: noop, remove: noop }; className = ""; id = ""; disabled = false; hidden = false;
  isConnected = true; scrollHeight = 0; clientHeight = 0; words = "";
  constructor(readonly tag: string, words = "") { this.words = words; }
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children.at(-1); }
  get textContent(): string { return this.words + this.children.map((child) => child.textContent).join(""); }
  set textContent(words: string) { this.children = []; this.words = words; }
  appendChild(child: PageNode) { this.children.push(child); return child; }
  removeChild(child: PageNode) { this.children.splice(this.children.indexOf(child), 1); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); if (name === "id") this.id = value; }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  addEventListener(type: string, listener: (event: unknown) => void) { this.listeners.set(type, listener); }
  closest() { return null; }
  querySelector() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
  focus() {}
  all(): PageNode[] { return [this, ...this.children.flatMap((child) => child.all())]; }
}

/** A widget as a chat app runs it, showing `data`. */
export function widget(name: WidgetName, data: object) {
  const [config, ...scripts] = [...widgetHtml(name, { canWrite: true, consoleOrigin: "https://oma.example" })
    .matchAll(/<script(?: type="application\/json" id="oma-config")?>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const body = new PageNode("body"), settings = new PageNode("script", config);
  settings.id = "oma-config";
  body.appendChild(settings);
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [], errors: unknown[] = [];
  let receive: (event: unknown) => void = noop;
  const parent = { postMessage: (message: { method?: string; params?: never }) => { if (message.method === "tools/call") calls.push(message.params!); } };
  const document = {
    body, documentElement: new PageNode("html"), activeElement: body, addEventListener: noop,
    createElement: (tag: string) => new PageNode(tag), createElementNS: (_: string, tag: string) => new PageNode(tag),
    createTextNode: (words: string) => new PageNode("#text", words),
    getElementById: (key: string) => body.all().find((node) => node.id === key) ?? null, querySelector: () => null,
    querySelectorAll: () => body.all().filter((node) => node.tag === "button" && node.attributes.has("data-busy")),
  };
  const window = { parent, document, console: true, innerWidth: 900, addEventListener: (type: string, listener: (event: unknown) => void) => {
    if (type === "message") receive = listener;
  } };
  const page = createContext({ window, document, URL, setTimeout: noop, console: { error: (error: unknown) => errors.push(error) } });
  for (const script of scripts) runInContext(script, page);
  receive({ source: parent, data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: data } } });
  assert.deepEqual(errors, []);
  const buttons = () => body.all().filter(({ tag }) => tag === "button");
  return {
    words: () => body.children.slice(1).map((node) => node.textContent).join(" "),
    buttons: () => buttons().map((node) => node.textContent.trim()).filter(Boolean),
    click: (label: string) => {
      buttons().find((node) => node.textContent.trim() === label)!.listeners.get("click")!({ target: body, preventDefault: noop });
      assert.deepEqual(errors, []);
    },
    type: (words: string) => body.all().find(({ tag }) => tag === "textarea")!.listeners.get("input")!({ target: { value: words } }),
    /** The colours it draws with, in order. */
    tints: () => body.all().flatMap((node) => node.attributes.get("data-tint") ?? []),
    css: widgetSource(name).css ?? "",
    calls,
  };
}
