"use client";

import { useSyncExternalStore } from "react";
import { getUiScale, subscribeUiScale } from "@/lib/ui-scale";
import { COMPACT_MAX_HEIGHT, COMPACT_MAX_WIDTH, SNUG_MAX_WIDTH } from "@/lib/viewport-breakpoints";

/**
 * Compact mode: one column instead of three.
 *
 * Below the compact size the board cannot share the window with both side
 * columns, so the columns become drawers that slide over the board, the top
 * bar folds into one menu, and each board toolbar folds into one button.
 *
 * `globals.css` defines a Tailwind `compact:` variant for the style-only half
 * of the switch (heights, min-heights, font sizes). It keys on the
 * `data-compact` attribute this module stamps on <html>, so the two can never
 * disagree; the boot script in layout.tsx stamps it before first paint.
 *
 * The numbers are SHELL pixels: the interface size (ui-scale.ts) zooms the
 * whole shell, so the media queries are built from the live factor.
 */
export { COMPACT_MAX_WIDTH, COMPACT_MAX_HEIGHT, SNUG_MAX_WIDTH };

/*
 * COMPACT_MAX_HEIGHT: a short window is compact whatever its width. A phone
 * held sideways (e.g. 932x430) clears the width test but the desktop
 * layout's minimum heights would push the board's bottom off the screen.
 *
 * SNUG_MAX_WIDTH: between the compact cutoff and here the top bar's labelled
 * buttons drop to their icons. An overflowing bar makes a phone browser widen
 * its layout viewport and shrink the whole page (see AppMenu).
 */

/**
 * `max-width` rather than the `(width < 900px)` range form: the range syntax
 * needs a 2022-or-later browser, and this decides the whole layout. The 0.02
 * keeps a fractional window width (899.5px, which happens on scaled displays)
 * from landing between this query and its `min-width` complement.
 */
export function narrowMediaQuery(scale: number): string {
  return `(max-width: ${COMPACT_MAX_WIDTH * scale - 0.02}px)`;
}

export function shortMediaQuery(scale: number): string {
  return `(max-height: ${COMPACT_MAX_HEIGHT * scale - 0.02}px)`;
}

/**
 * The whole compact test as one query, the form the boot script asks before
 * first paint. The comma is an OR: either measurement being short is enough.
 */
export function compactMediaQuery(scale: number): string {
  return `${narrowMediaQuery(scale)}, ${shortMediaQuery(scale)}`;
}

export function snugMediaQuery(scale: number): string {
  return `(max-width: ${SNUG_MAX_WIDTH * scale - 0.02}px)`;
}

interface ViewportQueries {
  scale: number;
  narrow: MediaQueryList;
  short: MediaQueryList;
  snug: MediaQueryList;
}

let queries: ViewportQueries | undefined;
const listeners = new Set<() => void>();

/*
 * THE ON-SCREEN KEYBOARD IS NOT A SHORT WINDOW. A browser may shrink the
 * window while its keyboard is up, which leaves a tablet on its side well
 * under the compact height. Switching layouts then swaps the columns for
 * drawers, the field being typed in loses focus, the keyboard closes, the
 * window grows back and the layout switches again: no field on the page can
 * be typed in.
 *
 * So the height half of the test has an ACCEPTED answer, and a short answer
 * that arrives while a text field has focus is not accepted. It is asked again
 * once focus has left and the keyboard has had time to close; a window that is
 * still short then really is short. Width is never held: no keyboard narrows
 * a window.
 */
let acceptedShort: boolean | undefined;
let watchingForRelease = false;
let releaseTimer: number | undefined;

/** Longer than a keyboard takes to slide away on either mobile platform. */
export const KEYBOARD_CLOSE_MS = 500;

/** Input types that take no text, so raise no keyboard. */
const KEYLESS_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function textFieldHasFocus(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const element = document.activeElement;
  if (element instanceof HTMLInputElement) {
    return !KEYLESS_INPUT_TYPES.has(element.type);
  }
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}

function stopWatchingForRelease(): void {
  if (!watchingForRelease) {
    return;
  }
  watchingForRelease = false;
  document.removeEventListener("focusout", scheduleRelease);
  window.clearTimeout(releaseTimer);
  releaseTimer = undefined;
}

/**
 * Focus has left a field. Stepping to the next field fires this too, so the
 * answer waits out the keyboard and then looks at where focus ended up.
 */
function scheduleRelease(): void {
  window.clearTimeout(releaseTimer);
  releaseTimer = window.setTimeout(() => {
    releaseTimer = undefined;
    if (!textFieldHasFocus() && settleShort()) {
      notify();
    }
  }, KEYBOARD_CLOSE_MS);
}

/**
 * Accepts the height query's answer unless a keyboard explains it. True when
 * the accepted answer changed.
 */
function settleShort(): boolean {
  if (!queries) {
    return false;
  }
  const matches = queries.short.matches;
  if (matches && acceptedShort === false && textFieldHasFocus()) {
    if (!watchingForRelease) {
      watchingForRelease = true;
      document.addEventListener("focusout", scheduleRelease);
    }
    return false;
  }
  stopWatchingForRelease();
  if (matches === acceptedShort) {
    return false;
  }
  acceptedShort = matches;
  return true;
}

/**
 * The height query is listened to for as long as it exists, not only while
 * something is subscribed: its accepted answer is state, and a change missed
 * with no subscriber would leave it stale.
 */
function handleShortChange(): void {
  if (settleShort()) {
    notify();
  }
}

function getQueries(): ViewportQueries | undefined {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return undefined;
  }
  const scale = getUiScale();
  if (queries && queries.scale === scale) {
    return queries;
  }
  if (queries) {
    queries.narrow.removeEventListener("change", notify);
    queries.short.removeEventListener("change", handleShortChange);
    queries.snug.removeEventListener("change", notify);
  }
  queries = {
    scale,
    narrow: window.matchMedia(narrowMediaQuery(scale)),
    short: window.matchMedia(shortMediaQuery(scale)),
    snug: window.matchMedia(snugMediaQuery(scale)),
  };
  queries.short.addEventListener("change", handleShortChange);
  settleShort();
  if (listeners.size > 0) {
    queries.narrow.addEventListener("change", notify);
    queries.snug.addEventListener("change", notify);
  }
  return queries;
}

function notify(): void {
  stampViewportAttributes();
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Whether the window is compact right now, for callers outside React.
 *
 * A media query, not `window.innerWidth`: a mobile browser widens the layout
 * viewport when content overflows it, so `innerWidth` on a 390px phone can
 * report 935 and answer this question backwards. Media queries are evaluated
 * against the initial containing block, which is the number that matters.
 */
export function isCompactViewport(): boolean {
  const current = getQueries();
  return current ? current.narrow.matches || acceptedShort === true : false;
}

export function isSnugViewport(): boolean {
  return getQueries()?.snug.matches ?? false;
}

/**
 * Writes the two answers onto <html> for the CSS variants. Idempotent; called
 * on every change of window or scale, and once by UiScaleRestore on mount.
 */
export function stampViewportAttributes(): void {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  const compact = isCompactViewport();
  const snug = isSnugViewport();
  if (compact !== root.hasAttribute("data-compact")) {
    if (compact) {
      root.setAttribute("data-compact", "");
    } else {
      root.removeAttribute("data-compact");
    }
  }
  if (snug !== root.hasAttribute("data-snug")) {
    if (snug) {
      root.setAttribute("data-snug", "");
    } else {
      root.removeAttribute("data-snug");
    }
  }
}

let scaleUnsubscribe: (() => void) | undefined;

function subscribe(onChange: () => void): () => void {
  const current = getQueries();
  if (!current) {
    return () => {};
  }
  if (listeners.size === 0) {
    current.narrow.addEventListener("change", notify);
    current.snug.addEventListener("change", notify);
    // A new scale means new queries: rebuild them and re-answer.
    scaleUnsubscribe = subscribeUiScale(() => {
      getQueries();
      notify();
    });
  }
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      queries?.narrow.removeEventListener("change", notify);
      queries?.snug.removeEventListener("change", notify);
      scaleUnsubscribe?.();
      scaleUnsubscribe = undefined;
    }
  };
}

function getServerSnapshot(): boolean {
  return false;
}

/**
 * Re-renders when the window crosses the compact threshold.
 *
 * The server has no width to measure, so it renders the full three-column
 * layout and the client corrects on the first paint.
 */
export function useIsCompactViewport(): boolean {
  return useSyncExternalStore(subscribe, isCompactViewport, getServerSnapshot);
}

/** Keeps the <html> viewport attributes live for as long as it is mounted. */
export function subscribeViewportAttributes(): () => void {
  stampViewportAttributes();
  return subscribe(() => {});
}
