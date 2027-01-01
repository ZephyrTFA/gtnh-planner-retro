# Domain model (src/lib/model)

Types, Zod schemas, resource keys, recipe rules, and the load funnel
(`project-normalize.ts`) every saved or imported plan passes through.

## Cells are items

- A filled cell is an ordinary ITEM; it never satisfies its fluid's slot or the reverse.
  `resourceMatchesInput` compares kinds strictly. Don't add a cross-kind branch.
- Crossing forms takes a machine, as in the game (thousands of Canner recipes). The
  pipeline also mirrors fluid Canner recipes into a free "Tank" map (0 EU, 1 tick, real
  slots including empty cells).
- Loose cell wires (always on): a cell and its fluid may wire directly either way. The
  edge stays same-kind and carries the Canner's litres per cell on `edge.crossForm`,
  fetched at wire time; no ratio found, no wire. The pair question is
  `getCrossFormCellMatch` (resources.ts). The rule lives only in the gesture, edge survival
  (`isFactoryEdgeStillValid`, `dropCrossFormConnections`) and the solver expansion.
- Never auto-convert at a guessed 1000 L per cell: it hid a real machine, its empty cells
  and its power.
- `isFluidEquivalentToFilledCell` (name-tolerant) is shared by search, the loose-wire pair
  match and Pool's cell pairs. It converts nothing: only a Canner ratio lets anything wire.
- `dropCrossFormConnections` compares KINDS only, never ids (slots legitimately carry ids
  the edge does not).

## Ore dictionary and concrete items

- Concrete items carry their oredict membership. Uses of a concrete item include exact
  recipes, compatible oredict recipes and alternatives that contain it.
- A recipe picked from a concrete item keeps that concrete item in its slots through
  creation, refresh and reload (Spruce Log never silently becomes Oak Log). Handles and
  matching use the effective rendered resource, overrides included.
- Unresolved oredict slots cycle their ART only; names stay "Any ...", and rates, wire
  colours, handles and solver identity stay fixed. Never store animation frames or invent a
  concrete source for an icon (`category-presentation.ts`).
- A slot never switches to its own recipe's product (`switchesSlotToOwnProduct`): a pick
  from "what makes X" leaves X out of the inputs, and the funnel lets go of saved ones
  and the wires that fed them. A slot that is the product at any damage is not a switch
  for the funnel (a Vacuum Freezer recools a used coolant cell into the fresh one, and
  the Vacuum Reactor's port carries the fresh cell's id): a wire set that slot, and both
  stay. Exam: the coolant block of `edge-input-overrides.test.ts`.

## Shared machines (shared-machine.ts)

- One card can run several recipes on one machine. Section 0 is `recipeId`; sections
  1..n are `FactoryNode.extraRecipes`. Count, tier, power and knobs are shared; slots,
  wires and oredict picks are per section.
- Addressing: section handles wear an `r<n>:` prefix (`sectionHandleId` /
  `splitSectionHandleId`); a section's solve node is `card#r<n>` (`sectionNodeId`).
  Anything resolving "the recipe at this handle" reads the section (`sectionNodeView`),
  never `node.recipeId` alone.
- `removeRecipeSection` (a factory-store action) drops the section's wires and renumbers
  later ones; removing section 0 promotes the next. Generators, crop farms and custom rate
  cards never share. Exam: `shared-machine.test.ts`.

## Boards and lists

- `board-windows.ts` (`computeBoardLevelView`) decides what the canvas shows: the root plus
  every open board, recursively. `board-paper.ts` picks papers (`pickBoardPaper`,
  `paperForBoardId`). `flattenBoards` surfaces members where their frames stood.
- `machine-list.ts` (`buildMachineList`): one row per card. Build counts the card's
  `machineCount`; Solve / Pool sum its sections' required machines, fractions kept.
- Card attachment uses `parentId` on a machine or drawer. Its position is relative to that
  parent, just like a board member's position is relative to its frame. `card-attachments.ts`
  owns cycle repair, coordinate conversion, the shared drag-preview/drop target selector and the
  rule that attached cards' wires stay in the graph but are hidden on the canvas. The selector
  ranks suppliers before consumers, then unrelated cards.

## The load funnel (project-normalize.ts)

`normalizeLoadedProject` snaps positions to the grid and migrates legacy shapes (trash
cans to trash drawers, stored setup rules dropped, cross-form wires dropped). Unknown keys
are stripped by the Zod schema on import, paste and server paths, not here; IndexedDB
loads are not schema-parsed. Old plans must keep opening: add a migration rather than
breaking a schema. `datasetVersionId` is optional for that compatibility: new saves record
the exact dataset, while opening prefers it and falls back to `addonSetId` or the default pack.

The cross-form wire drop asks the card for a slot of the wire's kind, so it must ask
`applyRecipeInputOverrides` too: a machine that bills an input the recipe never carried
(the Bacterial Vat's hatch material, a crop card's opt-in water and fertilizer) has a real
port, and a saved wire into it is honest. `crop-supply.test.ts` pins both directions.

## Crops (passive-production.ts)

- Industrial Farm water is always on (`cropWaterSupply`, normal Water first,
  no `none` rung). Its port is OPTIONAL: an unwired port is an infinite supply,
  while a wired port is limited by the flow available on that line. A Crop
  Manager keeps water opt-in with `none` first.
- Fertilizer is a farm DEFAULT (`cropFertilizerSupply`, plain Fertilizer) and an
  OPTIONAL port. `None` stays because an Industrial Farm can run without
  fertilizer and only loses the +10 food. An unwired optional port is an
  infinite supply and keeps the farm fed; a wired port is limited by its line.
  A Fertilizer Unit locks the selector to enriched fertilizer. The old
  `cropIfFertilized` rung remains only as a legacy saved-plan input, not a dial.
  A Crop Manager leaves fertilizer off: `MTECropManager.applyFertilizer` eats
  item fertilizer when its tank is empty.
- Rates are per PLANTED CROP, because that is the unit a crop card scales by
  (`cropsNhHarvesterMachineCount`): a stick under a Crop Manager drinks its own decay
  (one of each fluid per 256-tick growth tick), and a farm's fixed 100-tick cycle is
  spread over the crops its seed bed holds, the same way `cropsNhEutPerCrop` spreads
  its power.
- Fluids fill POTENCY, not litres (`PotencyLoader`): distilled water is worth 2,
  enriched fertilizer 10, and a Fertilizer Unit's own registry knows enriched alone at
  1, so the unit demands it and drinks ten times the volume.
