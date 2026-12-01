// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A matchMedia that answers one way for every query.
 *
 * Defined onto the window rather than spied: this jsdom has no matchMedia at all,
 * which is also why `compact-view` treats a missing one as "not compact" instead
 * of assuming it can call it.
 */
function stubMatchMedia(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) =>
      ({
        matches,
        media,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

describe("compact viewport", () => {
  beforeEach(() => {
    // Both modules cache: compact-view keeps one MediaQueryList, workspace-view
    // reads its defaults once. Each case needs them built against its own stub.
    vi.resetModules();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("is not compact where there is no matchMedia to ask", async () => {
    const { isCompactViewport } = await import("./compact-view");

    expect(isCompactViewport()).toBe(false);
  });

  it("asks a media query, not window.innerWidth", async () => {
    // A mobile browser widens the layout viewport when a page overflows it, so a
    // 390px phone showing this app used to report an innerWidth of 935 — which is
    // how the one device with room for neither column got both of them.
    stubMatchMedia(true);
    Object.defineProperty(window, "innerWidth", { value: 935, configurable: true });

    const { isCompactViewport } = await import("./compact-view");

    expect(isCompactViewport()).toBe(true);
  });

  it("is not compact on a window with room for the columns", async () => {
    stubMatchMedia(false);

    const { isCompactViewport } = await import("./compact-view");

    expect(isCompactViewport()).toBe(false);
  });

  it("starts a compact window on the board, with both columns closed", async () => {
    stubMatchMedia(true);

    const { readWorkspaceViewSnapshot } = await import("./workspace-view");
    const workspace = readWorkspaceViewSnapshot();

    expect(workspace.leftPanelOpen).toBe(false);
    expect(workspace.rightPanelOpen).toBe(false);
  });

  it("starts a wide window with both columns open", async () => {
    stubMatchMedia(false);

    const { readWorkspaceViewSnapshot } = await import("./workspace-view");
    const workspace = readWorkspaceViewSnapshot();

    expect(workspace.leftPanelOpen).toBe(true);
    expect(workspace.rightPanelOpen).toBe(true);
  });

  it("keeps a shared plan from opening a drawer over a compact board", async () => {
    // Both columns open is ordinary advice from a plan built on a desktop. Obeyed
    // on a phone it would stack two full-height drawers over the board it is
    // trying to show off.
    stubMatchMedia(true);

    const { applyPlanView } = await import("./plan-view");
    const { readWorkspaceViewSnapshot } = await import("./workspace-view");
    applyPlanView({ leftPanelOpen: true, rightPanelOpen: true, favouritesOnly: true });

    const workspace = readWorkspaceViewSnapshot();
    expect(workspace.leftPanelOpen).toBe(false);
    expect(workspace.rightPanelOpen).toBe(false);
    // Everything else the plan carries still lands.
    expect(workspace.favouritesOnly).toBe(true);
  });
});

/**
 * A matchMedia whose height answer can be changed mid-test, the way a browser
 * changes it when its keyboard opens. Width queries always answer wide.
 */
function stubResizableMatchMedia() {
  const shortLists: Array<{ matches: boolean; fire: () => void }> = [];
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => {
      const handlers = new Set<() => void>();
      const list = {
        matches: false,
        media,
        onchange: null,
        addEventListener: (_type: string, handler: () => void) => handlers.add(handler),
        removeEventListener: (_type: string, handler: () => void) => handlers.delete(handler),
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      };
      if (media.includes("max-height") && !media.includes("max-width")) {
        shortLists.push({
          get matches() {
            return list.matches;
          },
          set matches(value: boolean) {
            list.matches = value;
          },
          fire: () => handlers.forEach((handler) => handler()),
        });
      }
      return list as unknown as MediaQueryList;
    },
  });
  return {
    setShort(short: boolean) {
      for (const list of shortLists) {
        if (list.matches !== short) {
          list.matches = short;
          list.fire();
        }
      }
    },
  };
}

function focusNew<K extends "input" | "textarea">(tag: K, type?: string): HTMLElementTagNameMap[K] {
  const field = document.createElement(tag);
  if (type) {
    field.setAttribute("type", type);
  }
  document.body.append(field);
  field.focus();
  return field;
}

describe("compact viewport under an on-screen keyboard", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    window.localStorage.clear();
    document.body.replaceChildren();
    document.documentElement.removeAttribute("data-compact");
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("stays in the full layout when the window turns short under a focused text field", async () => {
    // The layout switch is what takes focus off the field, so a keyboard that
    // shrinks the window must never cause one.
    const media = stubResizableMatchMedia();
    const { isCompactViewport, subscribeViewportAttributes } = await import("./compact-view");
    const unsubscribe = subscribeViewportAttributes();
    const field = focusNew("input");

    media.setShort(true);

    expect(isCompactViewport()).toBe(false);
    expect(document.documentElement.hasAttribute("data-compact")).toBe(false);
    expect(document.activeElement).toBe(field);
    unsubscribe();
  });

  it("holds through a step from one text field to the next", async () => {
    const media = stubResizableMatchMedia();
    const { isCompactViewport, subscribeViewportAttributes, KEYBOARD_CLOSE_MS } = await import(
      "./compact-view"
    );
    const unsubscribe = subscribeViewportAttributes();
    focusNew("input");
    media.setShort(true);

    focusNew("textarea");
    vi.advanceTimersByTime(KEYBOARD_CLOSE_MS + 1);

    expect(isCompactViewport()).toBe(false);
    unsubscribe();
  });

  it("goes compact once focus has left and the window is still short", async () => {
    const media = stubResizableMatchMedia();
    const { isCompactViewport, subscribeViewportAttributes, KEYBOARD_CLOSE_MS } = await import(
      "./compact-view"
    );
    const unsubscribe = subscribeViewportAttributes();
    const field = focusNew("input");
    media.setShort(true);

    field.blur();
    expect(isCompactViewport()).toBe(false);
    vi.advanceTimersByTime(KEYBOARD_CLOSE_MS + 1);

    expect(isCompactViewport()).toBe(true);
    expect(document.documentElement.hasAttribute("data-compact")).toBe(true);
    unsubscribe();
  });

  it("stays in the full layout when the keyboard closes and the window grows back", async () => {
    const media = stubResizableMatchMedia();
    const { isCompactViewport, subscribeViewportAttributes, KEYBOARD_CLOSE_MS } = await import(
      "./compact-view"
    );
    const unsubscribe = subscribeViewportAttributes();
    const field = focusNew("input");
    media.setShort(true);

    field.blur();
    media.setShort(false);
    vi.advanceTimersByTime(KEYBOARD_CLOSE_MS + 1);

    expect(isCompactViewport()).toBe(false);
    unsubscribe();
  });

  it("goes compact at once when the window turns short with no text field focused", async () => {
    const media = stubResizableMatchMedia();
    const { isCompactViewport, subscribeViewportAttributes } = await import("./compact-view");
    const unsubscribe = subscribeViewportAttributes();
    // A checkbox raises no keyboard, so it explains nothing.
    focusNew("input", "checkbox");

    media.setShort(true);

    expect(isCompactViewport()).toBe(true);
    expect(document.documentElement.hasAttribute("data-compact")).toBe(true);
    unsubscribe();
  });
});
