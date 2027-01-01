"use client";

/** Tells which section of a long page is being read, for the list beside it that marks it. */

import { useCallback, useEffect, useRef, useState } from "react";

/** How a person scrolls on by themselves, once a section was picked from the list. */
const moves = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/**
 * The section being read: the last whose heading has scrolled past the top third of the window, and at the page's end
 * the last of all. One picked from the list stays the one being read until the person scrolls on, since a short section
 * near the end never gets that far up. `first` is the one the page opens at, if any. Returns the section, and what to
 * call when one is picked.
 */
export function useCurrentSection(ids: string[], first?: string) {
  const [current, setCurrent] = useState(first);
  const picked = useRef(first !== undefined);
  const key = ids.join(" ");
  useEffect(() => {
    const sections = key.split(" ").map((id) => document.getElementById(id)).filter((node): node is HTMLElement => Boolean(node));
    if (!sections.length) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (picked.current) return;
      const { scrollTop, scrollHeight } = document.documentElement;
      const atEnd = scrollTop > 0 && scrollTop + window.innerHeight >= scrollHeight - 2;
      // Before the page has scrolled that far, its opening is still being read.
      const line = Math.min(scrollTop, window.innerHeight / 3);
      setCurrent(sections.filter((node) => atEnd || node.getBoundingClientRect().top <= line).at(-1)?.id);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const moved = () => { picked.current = false; };
    update();
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule);
    for (const move of moves) window.addEventListener(move, moved, { passive: true, capture: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      for (const move of moves) window.removeEventListener(move, moved, { capture: true });
    };
  }, [key]);
  const pick = useCallback((id: string) => {
    picked.current = true;
    setCurrent(id);
  }, []);
  return [current, pick] as const;
}
