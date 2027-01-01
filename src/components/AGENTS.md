# App UI (src/components)

The board has its own notes in `flow/AGENTS.md`, the Pool worksheet in `pool/AGENTS.md`.

## Interface scale: two pixel spaces

- `src/lib/ui-scale.ts` owns the size setting (60-200% of a default that is itself
  `UI_SCALE_BASE`, or `UI_SCALE_PHONE_BASE` on compact screens). A boot script in
  `layout.tsx` stamps `--ui-scale`, `data-compact` and `data-snug` before first paint.
- The app shell is CSS-`zoom`ed (`.ui-scale-shell`); the board UNZOOMS itself and carries
  the factor through its camera (`boardMaxZoom`, `boardZoomScale`). Never CSS-zoom the
  board: React Flow then measures cards and the pointer in two different spaces.
- Every measurement must know its space. REAL px: `clientX`, `getBoundingClientRect`,
  `window.innerWidth`, anything inside `.react-flow`, anything portaled to `document.body`.
  SHELL px: `offsetWidth`, `clientWidth`, `scrollLeft`, style lengths, ResizeObserver rects.
  The ratio is `getUiScale()`. Body portals keep real-px positioning and wear `.ui-zoom`.
- Viewport units are not divided by zoom: inside the shell use `--ui-vh` / `--ui-vw` /
  `--ui-dvh`, never bare `vh` / `vw`.
- The `compact:` / `snug:` Tailwind variants key on the html attributes, not media
  queries. `getUiScale()` is 1 where `matchMedia` is missing (server, jsdom).

## Compact mode (phones, small windows)

- `src/lib/compact-view.ts`: compact under 900px wide OR 560px tall (shell px). Ask the
  media query, never `window.innerWidth`, which mobile browsers widen when content overflows.
- An on-screen keyboard is not a short window. A short answer that arrives while a text
  field has focus is held until focus has left for `KEYBOARD_CLOSE_MS`; switching layouts
  under a keyboard takes focus off the field and no field can be typed in. Width is never
  held. The viewport meta also asks for `interactive-widget=resizes-visual`. Pinned by the
  keyboard block of `src/lib/compact-view.test.ts`.
- Compact swaps the three columns for the board plus two drawers (`PanelDrawer`), the top
  bar for `AppMenu`, each toolbar for one folded button. Drawers track the finger by
  writing `translate`, not `transform`: Tailwind's translate utilities set `translate`, and
  a `transform` would compose with it and double the offset. Pair any min-height with
  `compact:min-h-0`.

## Recipe search (RecipeSearchOverlay.tsx)

- `RecipeBrowser.tsx` owns the query state. `browseResource` / `clearResourceBrowser` are
  the only doors in and out. A query is clauses (`recipe-query.ts`) plus ANY / ALL / ONLY
  per side; the dataset engine does the set algebra in a browser worker
  (`src/lib/server/AGENTS.md`).
- Machine chips are a persisted multi-select (`machine-map-selection.v1`), sent as
  `mapMode` + `map=`; counts always cover everything that matched.
- Results page through machine sections in chip order. An open section short of its
  count shows skeletons; the first (`[data-awaiting-page]`) asks for the next page, and
  `onLoadMore` only advances from a page that has landed (`landedRecipePageKeyRef`).
- Back/forward stacks live in the store (`browseBack` / `browseForward`); Alt+arrows and
  a bare Backspace walk them.
- An add lands at `nearestFreeSpot` and the camera follows. An add started from a card's
  port wires only the clicked resource (`addConnectedRecipeNodeToState`). Refactor
  (`beginRecipeRefactor` -> `refactorNodeWithRecipe`) replaces the card in place,
  re-docking wires whose resource survives; if none would survive, it lands beside instead.
- The tier ceiling also filters generator cards by their `unlock` chip, client side
  (`powerUnlockWithinTier`); a source with no chip is never filtered.
- A machine pin (`recipeBrowserMachinePin`) scopes the maps to one machine and adds a
  recipe section to an existing card (`addRecipeToNode`).
## Inspector and panels

- Left items panel 256 shell px. The right column starts at 234 and drags to 520 from its
  left edge (`PanelResizeHandle`, stored as `rightPanelWidth`, one width for both tabs);
  drawers keep the 256 and 234 caps and have no handle. A drag paints `--right-panel-width`
  on the grid and writes the workspace view once, on release. Pinned by
  `PanelResizeHandle.test.tsx` and the width block of `src/lib/workspace-view.test.ts`. The
  grid track that keeps 320px of board on a narrow window, and the preview write, live in
  `ColumnWorkspace` and have no unit test: check them in the real app.
  Keep virtual-list row heights in sync with the CSS (`inspector/panel.css`).
- Resources show Raw or Net, switched in the first section header (Raw by default). In
  Solve, drawer rate rows hang under their resource like files in a folder
  (`BoundaryDrawers` in `inspector/flow-sections.ts`).
- The machine list is one row per CARD, never merged (`buildMachineList` in
  `src/lib/model/machine-list.ts`).
- Power display (EU/t or amps at a tier) and rate units are view dials read through
  `useRateDisplayUnits`; memoized rows subscribe to both themselves.
- The column has two tabs, Resources and Tasks (`tasks/TaskBoardPanel.tsx`). The task list is
  personal state in localStorage (`src/lib/tasks/task-board.ts`), never plan data: it is the
  same on every design, stays editable on a read-only shared plan, and never re-solves. The
  chosen tab is a workspace preference. Pinned by `tasks/TaskBoardPanel.test.tsx`,
  `src/lib/tasks/task-board.test.ts` and the tab block of `InspectorPanel.test.tsx`.

## Interface languages (src/lib/i18n)

- Every player-facing string goes through `t("English")` (or `tPlural`, or `msg()` at a
  constant plus `td()` where shown); keys are double-quoted literals, the English is the
  key. `i18n-catalogs.test.ts` fails until `ru_RU.ts` and `zh_CN.ts` translate a new
  string, so add both translations in the same change. Components call `useT()`; text in
  useMemo lists the language. Never `t()` at module top level.
- Hydration renders English (the page is prerendered); `applyLanguage` in a layout effect
  switches before paint. `?lang=zh_cn` (any case, `-`, or just `zh`) wins over the
  saved language for that page and is never saved. Choosing a language saves it and
  reloads without `?lang=`. Catalogs load from `./apply.ts`
  only, so worker bundles that import `t()` carry none (workers render no text).
- Stays English: plan data, ids, machine and recipe-map names, tier names, units, the
  changelog, developer tools (DevMenu, router dials).

## Item names in other languages (src/lib/item-names.ts)

- A browser setting (Settings, Item names) overlays item and fluid names from the dataset's
  `locales/<locale>.json.gz`. Display goes through `resourceDisplayLabel` / `displayNameFor`;
  `resourceLabel` stays English because its result is stored in plans (edge and drawer
  labels). Never write a translated name into a plan.
- A component that shows names calls `useItemNamesVersion()` so it repaints when names
  arrive or the language changes; nothing rebuilds the board.
- Item search sends `lang`; the dataset engine adds substring matches on the translated
  names. English search drops non-Latin letters, so such a query uses translated names only.

## Hosted plans

- `HOSTED_PLANS_ENABLED` is independent of `ONLINE_FEATURES`; enabling the Worker-backed account
  and plan API must not enable the community hub.
- `FactoryPlannerApp` dispatches the shared `plan` parameter by id shape: hosted short ids use
  `open-short-link.ts`, while community post ids use the public community viewer when
  `ONLINE_FEATURES` is enabled.
- The plan bar's Save action uses the active design id. A create conflict falls back to updating
  that plan, and a successful save copies its `/?plan=<shortId>` link to the clipboard.
- `src/lib/hosted-plans/open-short-link.ts` captures the arrival parameter at module load,
  validates the fetched project, opens it as a NEW design, and removes the parameter. Safe mode
  does not auto-open it.
- With hosted accounts enabled, `startLibrarySync` reconciles IndexedDB with `/api/library`.
  Pulled designs appear in the existing Library, and `DesignTabs` shows the sync status.
- `HostedPlanHistoryDialog` lists the owner's revisions from `/api/plans/:id/revisions`.
  `openHostedPlanRevision` opens the selected R2 project through `importProjectAsDesign`, so a
  revision arrives as a NEW design and restores its saved view.

## Shared UI behaviour

- Dropdowns dismiss through `useDropdownDismiss`: the mouse fade counts from the nearest
  point the pointer has reached, so a panel that opens away from the pointer can be
  walked to. `fadeKeep` names the element a menu hangs from.
- Tooltips never keep themselves open: `pointer-events-none`, close as soon as the
  pointer leaves the control. Above-card tooltips anchor to their control when no card
  exists (the Pool worksheet).
- React's wheel handlers are passive: a control that adjusts on wheel needs a native
  non-passive listener to `preventDefault` the page scroll.
- Build heavy hover content lazily (pass a thunk).
- Rendered item textures keep the art in the middle half of the image; draw them at 2x
  the box.
- `DesignTabs` effects that grab refs must depend on `isHydrated`.
- Sounds (`src/lib/board-sounds.ts`) play on the canvas, recipe search, Pool worksheet and
  Library, all quiet, through one engine and its mute/volume. Firefox flushes audio at the
  end of a task: play a sound before heavy work and it is clipped.
- The Welcome tab (`welcome/`, state in `src/lib/welcome/welcome-tab.ts`) keeps its
  backdrop paused while hidden.
