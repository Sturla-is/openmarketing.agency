/**
 * Says which of the Console's controls was used: its label, what kind it is and where it sits. A label is sent only when
 * it is one OMA's source gives a control (`control-labels.json`, made by `scripts/generate-control-labels.mjs`); any other,
 * such as a campaign's name on its card, is `other`. What is typed or chosen from the owner's own data is never read.
 */

export type ControlUse = {
  control: string;
  kind: string;
  /** The page itself, the chat beside it, a dialog over it or a menu of links. */
  area: "chat" | "dialog" | "navigation" | "page";
  /** The nearest named part around it, such as "Campaign sections"; null when none has a name OMA gave it. */
  section: string | null;
  /** What a switch or a checkbox was turned to. */
  on?: boolean;
  /** The option picked in a list, when it is one of OMA's own. */
  choice?: string;
};

const OTHER = "other";
const PRESSED = "a[href],button,summary,[role=button],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=option],[role^=menuitem],[data-card]";
const FIELDS = "input,textarea";
// The design system's `Select`. Opening and searching it are steps to a choice, which `pickedOption` counts.
const SELECT = ".ds-select";
const PLACE = "[role=dialog],[role=alertdialog],dialog,nav,aside,section,form,[role=tablist],[role=group],[role=region],[role=menu],[role=toolbar]";
const TAG_KINDS: Record<string, string> = { a: "link", summary: "disclosure", textarea: "text" };
const INPUT_KINDS = new Set(["checkbox", "radio", "search", "file", "range", "date", "datetime-local", "month", "time", "color"]);
const ROLE_KINDS = new Set(["button", "tab", "switch", "checkbox", "radio", "option", "menuitem", "menuitemradio", "menuitemcheckbox"]);

const tidy = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** `text` as OMA's source writes it, `Copy …` for a label it adds a name to, or undefined for any other text. */
export function knownLabel(text: string | null | undefined, labels: ReadonlySet<string>): string | undefined {
  const label = tidy(text);
  if (!label) return undefined;
  if (labels.has(label)) return label;
  for (let end = label.lastIndexOf(" "); end > 0; end = label.lastIndexOf(" ", end - 1)) {
    const open = `${label.slice(0, end)} …`;
    if (labels.has(open)) return open;
  }
  return undefined;
}

function firstText(element: Element): string {
  for (const node of element.childNodes) {
    const text = tidy(node.nodeType === 3 ? node.nodeValue : node.nodeType === 1 ? firstText(node as Element) : "");
    if (text) return text;
  }
  return "";
}

function labelOf(element: Element, labels: ReadonlySet<string>): string | undefined {
  // A label with a count or a name beside it, such as "Drafts 4", is known by its first words.
  for (const text of [element.getAttribute("aria-label"), element.textContent, firstText(element), element.getAttribute("title")]) {
    const label = knownLabel(text, labels);
    if (label) return label;
  }
  return undefined;
}

function sectionOf(element: Element, labels: ReadonlySet<string>): string | null {
  for (let place = element.parentElement?.closest(PLACE); place; place = place.parentElement?.closest(PLACE)) {
    const named = place.getAttribute("aria-labelledby")?.split(" ")[0];
    const title = named ? place.ownerDocument.getElementById(named)?.textContent : null;
    const label = knownLabel(place.getAttribute("aria-label"), labels) ?? knownLabel(title, labels);
    if (label) return label;
  }
  return null;
}

function whereabouts(element: Element, labels: ReadonlySet<string>): Pick<ControlUse, "area" | "section"> {
  const area = element.closest("[role=dialog],[role=alertdialog],dialog") ? "dialog"
    : element.closest("#workspace-conversation,.runtime-chat") ? "chat" : element.closest("nav") ? "navigation" : "page";
  return { area, section: sectionOf(element, labels) };
}

/** The control a click landed on, or null when it was none, or a field, which counts when it changes. */
export function pressedControl(target: Element, labels: ReadonlySet<string>): ControlUse | null {
  const element = target.closest(PRESSED);
  // A click on a field, or on the label that belongs to it.
  if (!element || target.closest(`${FIELDS},${SELECT}`)) return null;
  // A card that opens with a click anywhere on it, named by `data-card`. Its form or caption doesn't open it.
  if (element.hasAttribute("data-card")) {
    const inner = target.closest("label,form,[role=dialog]");
    return inner && element.contains(inner) ? null
      : { control: knownLabel(element.getAttribute("data-card"), labels) ?? OTHER, kind: "card", ...whereabouts(element, labels) };
  }
  const role = element.getAttribute("role") ?? "";
  const kind = ROLE_KINDS.has(role) ? role : TAG_KINDS[element.localName] ?? "button";
  const checked = element.getAttribute("aria-checked");
  // Read before the click changes it, so what it is turned to is the opposite.
  return { control: labelOf(element, labels) ?? OTHER, kind, ...whereabouts(element, labels),
    ...((kind === "switch" || kind === "checkbox") && checked && { on: checked !== "true" }) };
}

function fieldLabel(field: HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement, labels: ReadonlySet<string>): string {
  const caption = field.labels?.[0];
  return knownLabel(field.getAttribute("aria-label"), labels) ?? (caption && labelOf(caption, labels))
    ?? knownLabel(field.getAttribute("placeholder"), labels) ?? OTHER;
}

/** The field that changed, by its own label. Never its value, except a tick. */
export function changedField(target: Element, labels: ReadonlySet<string>): ControlUse | null {
  if (!target.matches(FIELDS) || target.closest(SELECT)) return null;
  const field = target as HTMLInputElement | HTMLTextAreaElement;
  const kind = TAG_KINDS[field.localName] ?? (field.getAttribute("role") === "switch" ? "switch" : INPUT_KINDS.has(field.type) ? field.type : "text");
  return { control: fieldLabel(field, labels), kind, ...whereabouts(field, labels),
    ...((kind === "switch" || kind === "checkbox") && { on: (field as HTMLInputElement).checked }) };
}

/** The list whose `field` an option was picked for, by its own label. Never the option, except one OMA itself wrote. */
export function pickedOption(field: HTMLButtonElement, option: string, labels: ReadonlySet<string>): ControlUse {
  return { control: fieldLabel(field, labels), kind: "list", ...whereabouts(field, labels), choice: knownLabel(option, labels) ?? OTHER };
}
