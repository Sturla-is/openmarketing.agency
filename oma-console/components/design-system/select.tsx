/**
 * The console's one way to choose from a list, in place of the browser's own: a field that shows the choice and the list it
 * opens over the page, with a search on top once it holds more than ten. It works as the browser's does: a label names it,
 * its form gets the choice and can ask for one, the arrow keys and letters go through it, Enter chooses and Escape closes it.
 *
 * The field takes its look from the class its page gives the other fields (`ds-input`, `agt-input`); `select.css` has the rest.
 */

"use client";

import { Check, ChevronDown, LoaderCircle } from "lucide-react";
import {
  useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent as KeyPress, type ReactNode, type Ref,
  type RefObject,
} from "react";

import { SearchField } from "@/components/shared/search-field";

export type SelectOption<T extends string = string> = {
  value: T;
  label: string;
  /** What else there is to say about it, such as why it can't be chosen. Beside the label in the list, and searched with it. */
  note?: string;
  /** Goes before the label, such as a logo: in the list, and in the field once it is chosen. */
  icon?: ReactNode;
  disabled?: boolean;
  /** Stays in the list whatever is searched for, such as "Other model ID…". */
  pinned?: boolean;
};
export type SelectGroup<T extends string = string> = { label: string; options: readonly SelectOption<T>[] };
type Section<T extends string = string> = { label?: string; options: readonly SelectOption<T>[] };

const SEARCH_FROM = 11;
const GAP = 6, EDGE = 8, NARROWEST = 180, SHORTEST = 200, PAGE = 8;

/** The parts the list is drawn in: each group, the options on their own between groups, and the pinned ones. */
export function sectionsOf<T extends string>(items: readonly (SelectOption<T> | SelectGroup<T>)[]): Section<T>[] {
  const sections: Section<T>[] = [];
  let loose: { pinned: boolean; options: SelectOption<T>[] } | undefined;
  for (const item of items) {
    if ("options" in item) {
      loose = undefined;
      if (item.options.length) sections.push(item);
      continue;
    }
    if (loose?.pinned !== Boolean(item.pinned)) {
      loose = { pinned: Boolean(item.pinned), options: [] };
      sections.push(loose);
    }
    loose.options.push(item);
  }
  return sections;
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The options with every searched word in their label or note, and the pinned ones. */
export function matching<T extends string>(sections: Section<T>[], query: string): Section<T>[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return sections;
  return sections.map((section) => ({ ...section, options: section.options.filter(({ label, note, pinned }) => {
    const text = plain(`${label} ${note ?? ""}`);
    return pinned || words.every((word) => text.includes(word));
  }) })).filter(({ options }) => options.length);
}

/** The next option that can be chosen, `by` one on or back from `at` and round the ends; `at` when there is none. */
export function optionFrom(options: readonly SelectOption[], at: number, by: 1 | -1): number {
  for (let moved = 1; moved <= options.length; moved += 1) {
    const next = (at + by * moved + options.length * 2) % options.length;
    if (!options[next].disabled) return next;
  }
  return at;
}

/** The option that starts with what was typed: the next one for a letter, and the same one while more of it is typed. */
export function optionStarting(options: readonly SelectOption[], at: number, typed: string): number {
  const text = plain(typed);
  for (let moved = text.length > 1 ? 0 : 1; moved <= options.length; moved += 1) {
    const next = (Math.max(at, 0) + moved) % options.length;
    if (!options[next].disabled && plain(options[next].label).startsWith(text)) return next;
  }
  return at;
}

export type SelectProps<T extends string = string> = {
  options: readonly (SelectOption<T> | SelectGroup<T>)[];
  /** The choice, `""` for none yet. Without it the field keeps its own, from `defaultValue` on. */
  value?: T | "";
  defaultValue?: T | "";
  /** Called with another choice than the one shown, and with what was searched for to find it. */
  onChange?: (value: T, searched: string) => void;
  /** Shown while nothing is chosen. */
  placeholder?: string;
  /** Says that the options are still on their way, such as "Loading providers…". Those known already can be chosen meanwhile. */
  loading?: string;
  /** What the search of a long list is called, such as "Search models". */
  search?: string;
  /** Gives a short list a search too. */
  searchable?: boolean;
  /** Goes before a choice without one of its own, such as a filter's sign. */
  icon?: ReactNode;
  id?: string;
  /** The name its form gets the choice under. */
  name?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
  "aria-label"?: string;
  "aria-describedby"?: string;
};

export function Select<T extends string = string>({ options, value, defaultValue = "", onChange, placeholder = "Choose one", loading,
  search = "Search", searchable, icon, id, name, required, disabled, className, ref, "aria-label": label,
  "aria-describedby": describedBy }: SelectProps<T>) {
  const own = useId(), fieldId = id ?? own, listId = `${own}-list`;
  const field = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => field.current!, []);
  const [kept, setKept] = useState(defaultValue);
  /** The letter that opened the list, `""` when a press or an arrow key did; undefined while it is closed. */
  const [opened, setOpened] = useState<string>();
  const open = opened !== undefined;
  const sections = sectionsOf(options), all = sections.flatMap((section) => section.options);
  const current = value ?? kept, chosen = all.find((option) => option.value === current);

  function pick(option: SelectOption<T>, searched: string) {
    setOpened(undefined);
    field.current?.focus({ preventScroll: true });
    // "Other model ID…" chosen once more may bring another ID that was searched for.
    if (option.value === current && !(option.pinned && searched.trim())) return;
    setKept(option.value);
    onChange?.(option.value, searched);
    // The browser has no event for this, so the list tells of it itself: see `product-analytics.tsx`.
    field.current?.dispatchEvent(new CustomEvent("ds-select", { bubbles: true, detail: option.label }));
  }

  function press(event: KeyPress) {
    if (open || event.metaKey || event.ctrlKey || event.altKey) return;
    const letter = event.key.length === 1 && event.key !== " ";
    if (!letter && event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    // Some pages step through their cards on these keys.
    event.preventDefault();
    event.stopPropagation();
    setOpened(letter ? event.key : "");
  }

  return (
    <span className="ds-select">
      {/* Names its list only while that is open: the browser then leaves closing it to this button's own press. */}
      <button ref={field} type="button" id={fieldId} role="combobox" className={className ? `ds-select-field ${className}` : "ds-select-field"}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} aria-label={label} aria-describedby={describedBy}
        aria-required={required || undefined} aria-busy={loading ? true : undefined} disabled={disabled} popoverTarget={open ? `${listId}-box` : undefined} onKeyDown={press}
        onClick={(event) => {
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          setOpened(open ? undefined : "");
        }}>
        {chosen?.icon ? <span className="ds-select-icon">{chosen.icon}</span> : icon}
        <span className="ds-select-value" data-empty={!chosen || undefined}>{chosen?.label ?? loading ?? placeholder}</span>
        {loading ? <LoaderCircle className="spin" size={16} strokeWidth={2} aria-hidden="true" />
          : <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />}
      </button>
      {(name || required) && (
        // Never seen or reached. It gives the form the choice, and has the browser stop a form that still needs one.
        // eslint-disable-next-line react/forbid-elements
        <select className="ds-select-form" aria-hidden="true" tabIndex={-1} name={name} value={current} required={required} disabled={disabled}
          onChange={() => {}} onFocus={() => field.current?.focus()}>
          <option value={current}>{chosen?.label}</option>
        </select>
      )}
      {/* A list opened too early opens anew once its options are there, with room for them and its search. */}
      {open && <SelectList key={loading ? "loading" : "all"} id={listId} field={field} named={fieldId} sections={sections} current={current} typed={opened}
        loading={loading} search={!loading && (searchable || all.length >= SEARCH_FROM) ? search : undefined} onPick={pick}
        onClose={() => setOpened(undefined)} />}
    </span>
  );
}

/** Mounted while the list is open. In the browser's top layer, so no card, dialog or scrolling page cuts it off. */
function SelectList<T extends string>({ id, field, named, sections, current, typed, loading, search, onPick, onClose }: {
  id: string;
  field: RefObject<HTMLButtonElement | null>;
  /** The field's ID: the list goes by the field's name. */
  named: string;
  sections: Section<T>[];
  current: string;
  typed: string;
  loading?: string;
  search?: string;
  onPick: (option: SelectOption<T>, searched: string) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLSpanElement>(null), list = useRef<HTMLSpanElement>(null), searchBox = useRef<HTMLInputElement>(null);
  const size = useRef({ wide: 0, tall: 0 });
  const letters = useRef({ text: typed, at: 0 });
  const [query, setQuery] = useState(search ? typed : "");
  const shown = matching(sections, query), options = shown.flatMap((section) => section.options);
  /** The option the keyboard is on. Known by its value as well, for a newer list may take the place of this one while it is open. */
  const [mark, setMark] = useState(() => {
    const chosen = options.findIndex((option) => option.value === current && !option.disabled);
    const index = typed && !search ? optionStarting(options, chosen, typed) : typed || chosen < 0 ? optionFrom(options, -1, 1) : chosen;
    return { index, value: options[index]?.value };
  });
  const at = options[mark.index]?.value === mark.value ? mark.index : options.findIndex((option) => option.value === mark.value);
  const setAt = (index: number, among = options) => setMark({ index, value: among[index]?.value });
  const active = options[at] ? `${id}-${at}` : undefined;

  /** Under its field, over it where that leaves more room, or across it where neither leaves enough. */
  function place() {
    if (!box.current || !field.current) return;
    const { clientWidth, clientHeight } = document.documentElement;
    const { left, right, top, bottom } = field.current.getBoundingClientRect();
    if (bottom < 0 || top > clientHeight) return onClose();
    // What a phone's keyboard leaves of the screen. The field itself may be behind it.
    const seen = window.visualViewport, ceiling = (seen?.offsetTop ?? 0) + EDGE;
    const floor = ceiling + (seen?.height ?? clientHeight) - 2 * EDGE;
    const wide = Math.min(size.current.wide, clientWidth - 2 * EDGE), { tall } = size.current;
    const under = Math.max(bottom + GAP, ceiling), over = Math.min(top - GAP, floor);
    const up = tall > floor - under && over - ceiling > floor - under, room = up ? over - ceiling : floor - under;
    const across = room < Math.min(tall, SHORTEST), height = Math.min(tall, across ? floor - ceiling : room);
    Object.assign(box.current.style, {
      width: `${wide}px`, maxHeight: `${height}px`,
      left: `${left + wide <= clientWidth - EDGE ? Math.max(left, EDGE) : Math.max(right - wide, EDGE)}px`,
      top: `${across ? ceiling : up ? over - height : under}px`,
      // Over its field it keeps its height, so the search stays in place while the list gets shorter.
      height: up && !across ? `${height}px` : "auto",
    });
  }

  function go(next: number, middle = false) {
    setAt(next);
    const view = list.current, row = document.getElementById(`${id}-${next}`);
    if (!view || !row) return;
    const top = row.offsetTop, bottom = top + row.offsetHeight;
    if (middle) view.scrollTop = (top + bottom - view.clientHeight) / 2;
    else if (next === 0) view.scrollTop = 0;
    else if (top < view.scrollTop) view.scrollTop = top;
    else if (bottom > view.scrollTop + view.clientHeight) view.scrollTop = bottom - view.clientHeight;
  }

  function close() {
    // Hidden before the field has the keyboard again, so that Tab goes on from the field and not into the list.
    box.current?.hidePopover();
    field.current?.focus({ preventScroll: true });
    onClose();
  }

  const show = useEffectEvent(() => {
    const popover = box.current;
    if (!popover || popover.matches(":popover-open")) return;
    popover.showPopover();
    // As wide as its longest option, within limits, and never narrower than its field.
    const wide = Math.max(Math.ceil(popover.getBoundingClientRect().width), field.current?.offsetWidth ?? 0, NARROWEST);
    Object.assign(popover.style, { width: `${wide}px`, maxWidth: "none" });
    size.current = { wide, tall: Math.ceil(popover.getBoundingClientRect().height) };
    letters.current.at = performance.now();
    place();
    go(at, true);
    // On a phone the search waits for a tap: its keyboard would cover the list.
    (window.matchMedia("(pointer: coarse)").matches ? list.current : searchBox.current ?? list.current)?.focus({ preventScroll: true });
  });

  const press = useEffectEvent((event: KeyboardEvent) => {
    const { key, target } = event;
    if (key === "Escape" && !event.isComposing) {
      // Only the list closes, not the dialog or the card around it.
      event.preventDefault();
      event.stopImmediatePropagation();
      return close();
    }
    if (!(target instanceof Node && box.current?.contains(target))) return;
    // What is pressed in the list is meant for the list: no page steps on, and no form goes out.
    event.stopImmediatePropagation();
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const searching = target === searchBox.current, last = options.length - 1;
    const keys: Record<string, number | undefined> = {
      ArrowDown: optionFrom(options, at, 1), ArrowUp: optionFrom(options, at, -1),
      PageDown: optionFrom(options, Math.min(at + PAGE, last) - 1, 1), PageUp: optionFrom(options, Math.max(at - PAGE, 0) + 1, -1),
      ...(!searching && { Home: optionFrom(options, -1, 1), End: optionFrom(options, options.length, -1) }),
    };
    const to = keys[key];
    if (to !== undefined) {
      event.preventDefault();
      if (options.length) go(to);
    } else if (key === "Enter" || (key === " " && !searching)) {
      event.preventDefault();
      if (options[at] && !options[at].disabled) onPick(options[at], query);
    } else if (key === "Tab") close();
    else if (key.length === 1 && !searching) {
      // The letter goes on into the search that now has the keyboard.
      if (search) return searchBox.current?.focus();
      const { text, at: since } = letters.current;
      letters.current = { text: event.timeStamp - since < 700 ? text + key : key, at: event.timeStamp };
      go(optionStarting(options, at, letters.current.text));
    }
  });

  const away = useEffectEvent((event: PointerEvent) => {
    const { target } = event;
    // The browser closes the list. Nothing else, such as the dialog around it, takes that press for its own.
    if (!(target instanceof Node && (box.current?.contains(target) || field.current?.contains(target)))) event.stopImmediatePropagation();
  });

  const follow = useEffectEvent((target: EventTarget | null) => {
    if (!(target instanceof Node && box.current?.contains(target))) place();
  });

  useLayoutEffect(() => {
    show();
    const pressed = (event: KeyboardEvent) => press(event);
    const left = (event: PointerEvent) => away(event);
    const moved = (event: Event) => follow(event.target);
    const view = window.visualViewport;
    window.addEventListener("keydown", pressed, true);
    window.addEventListener("pointerdown", left, true);
    window.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    view?.addEventListener("resize", moved);
    view?.addEventListener("scroll", moved);
    return () => {
      window.removeEventListener("keydown", pressed, true);
      window.removeEventListener("pointerdown", left, true);
      window.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", moved);
      view?.removeEventListener("resize", moved);
      view?.removeEventListener("scroll", moved);
    };
  }, []);

  return (
    // A press in the list is not one on the card it was opened from. Spans, so the list may stand in a paragraph.
    <span ref={box} id={`${id}-box`} popover="auto" className="ds-select-list" onClick={(event) => event.stopPropagation()}
      onToggle={({ newState }) => { if (newState === "closed") onClose(); }}>
      {search && <SearchField ref={searchBox} label={search} placeholder={`${search}…`} className="ds-select-search" value={query}
        role="combobox" aria-expanded="true" aria-controls={id} aria-autocomplete="list" aria-activedescendant={active}
        autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="done"
        onChange={({ target }) => {
          const found = matching(sections, target.value).flatMap((section) => section.options);
          setQuery(target.value);
          setAt(optionFrom(found, -1, 1), found);
          if (list.current) list.current.scrollTop = 0;
        }} />}
      {search && <span className="ds-select-none" role="status">{query.trim() && options.every((option) => option.pinned) && `Nothing matches “${query.trim()}”.`}</span>}
      <span ref={list} id={id} role="listbox" tabIndex={-1} aria-labelledby={named} aria-activedescendant={active}
        aria-busy={loading ? true : undefined} className="ds-select-options">
        {shown.map((section, part) => (
          <span key={section.label ?? part} className="ds-select-part" role={section.label ? "group" : "presentation"}
            aria-labelledby={section.label ? `${id}-part-${part}` : undefined}>
            {section.label && <span id={`${id}-part-${part}`} className="ds-select-heading">{section.label}</span>}
            {section.options.map((option) => {
              const index = options.indexOf(option);
              return (
                <span key={option.value} id={`${id}-${index}`} role="option" className="ds-select-option" aria-selected={option.value === current}
                  aria-disabled={option.disabled || undefined} data-active={index === at || undefined}
                  onPointerMove={() => { if (index !== at && !option.disabled) setAt(index); }}
                  // The keyboard stays in the search, and a label around the field doesn't press it again.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => { event.preventDefault(); if (!option.disabled) onPick(option, query); }}>
                  {option.icon && <span className="ds-select-icon">{option.icon}</span>}
                  <span className="ds-select-words"><span>{option.label}</span>{option.note && <small>{option.note}</small>}</span>
                  {option.value === current && <Check size={16} strokeWidth={2.4} aria-hidden="true" />}
                </span>
              );
            })}
          </span>
        ))}
      </span>
      {loading && <span className="ds-select-loading" role="status"><LoaderCircle className="spin" size={16} strokeWidth={2} aria-hidden="true" />{loading}</span>}
    </span>
  );
}
