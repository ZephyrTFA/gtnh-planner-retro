import type { FactoryNode, FactoryProject, FactoryStorage } from "./types";

/** A card that can take another card as its React Flow parent. */
export type AttachableCard = FactoryNode | FactoryStorage;

type CardPosition = { x: number; y: number };
type CardWithPosition = {
  id: string;
  parentId?: string;
  pocketId?: string;
  position: CardPosition;
};

function cardsOf(project: Pick<FactoryProject, "nodes" | "storages">): AttachableCard[] {
  return [...project.nodes, ...(project.storages ?? [])];
}

function cardById(
  project: Pick<FactoryProject, "nodes" | "storages">,
  id: string,
): AttachableCard | undefined {
  return cardsOf(project).find((card) => card.id === id);
}

/**
 * The frame origin of a board, in root flow space. Legacy boards that have
 * never been fitted keep their members' old coordinate space, just as the
 * board flattening code does.
 */
function pocketOffset(project: FactoryProject, pocketId: string | undefined): CardPosition {
  const pockets = new Map((project.pockets ?? []).map((pocket) => [pocket.id, pocket]));
  let x = 0;
  let y = 0;
  const seen = new Set<string>();
  for (let id = pocketId; id !== undefined && !seen.has(id); ) {
    seen.add(id);
    const pocket = pockets.get(id);
    if (!pocket) break;
    if (pocket.size !== undefined) {
      x += pocket.position.x;
      y += pocket.position.y;
    }
    id = pocket.parentPocketId;
  }
  return { x, y };
}

/** A card's position in its board's coordinate space, before the frame offset. */
export function cardPositionInPocket(
  project: Pick<FactoryProject, "nodes" | "storages">,
  card: CardWithPosition,
): CardPosition {
  let x = card.position.x;
  let y = card.position.y;
  const seen = new Set<string>([card.id]);
  let parentId = card.parentId;
  while (parentId !== undefined && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = cardById(project, parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

/**
 * A card's position in root flow space. Attachment parents and board frames
 * both contribute their stored offsets; positions in the plan stay relative
 * to the immediate parent, which is what React Flow expects.
 */
export function absoluteCardPosition(
  project: FactoryProject,
  card: CardWithPosition,
): CardPosition {
  const position = cardPositionInPocket(project, card);
  const origin = pocketOffset(project, card.pocketId);
  return { x: position.x + origin.x, y: position.y + origin.y };
}

/** Convert a root-space position to the coordinate space of a new parent. */
export function relativeCardPosition(
  project: FactoryProject,
  card: CardWithPosition,
  absolute: CardPosition,
  parentId: string | undefined,
): CardPosition {
  if (parentId !== undefined) {
    const parent = cardById(project, parentId);
    if (parent) {
      const origin = absoluteCardPosition(project, parent);
      return { x: absolute.x - origin.x, y: absolute.y - origin.y };
    }
  }
  const origin = pocketOffset(project, card.pocketId);
  return { x: absolute.x - origin.x, y: absolute.y - origin.y };
}

/**
 * Whether `parentId` can be the parent of `itemId`: the target must exist, be
 * on the same board, and not be the card itself or one of its descendants.
 */
function canAttachCardWith(
  itemId: string,
  parentId: string,
  getCard: (id: string) => AttachableCard | undefined,
): boolean {
  const item = getCard(itemId);
  const parent = getCard(parentId);
  if (!item || !parent || item.id === parent.id || item.pocketId !== parent.pocketId) {
    return false;
  }
  const seen = new Set<string>([item.id]);
  let cursor: string | undefined = parentId;
  while (cursor !== undefined) {
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    const next = getCard(cursor);
    if (!next || next.pocketId !== item.pocketId) return false;
    cursor = next.parentId;
  }
  return true;
}

export function canAttachCard(
  project: Pick<FactoryProject, "nodes" | "storages">,
  itemId: string,
  parentId: string,
): boolean {
  return canAttachCardWith(itemId, parentId, (id) => cardById(project, id));
}

export interface CardAttachmentRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The best card within `maxGap` of a landed rectangle. A full gap of
 * `maxGap` is already far enough to detach, so the comparison is strict.
 * Priority wins first: suppliers, then consumers, then unrelated cards.
 * Distance and area break ties within a priority, matching the pointer drop.
 */
export function nearestAdjacentCard(
  rect: CardAttachmentRect,
  candidates: ReadonlyArray<{ id: string; rect: CardAttachmentRect; priority?: number }>,
  maxGap: number,
): string | undefined {
  let best: { id: string; distance: number; area: number; priority: number } | undefined;
  for (const candidate of candidates) {
    const dx = Math.max(
      candidate.rect.x - (rect.x + rect.width),
      rect.x - (candidate.rect.x + candidate.rect.width),
      0,
    );
    const dy = Math.max(
      candidate.rect.y - (rect.y + rect.height),
      rect.y - (candidate.rect.y + candidate.rect.height),
      0,
    );
    const distance = Math.hypot(dx, dy);
    if (distance >= maxGap) continue;
    const area = candidate.rect.width * candidate.rect.height;
    const priority = candidate.priority ?? 2;
    if (
      !best ||
      priority < best.priority ||
      (priority === best.priority &&
        (distance < best.distance || (distance === best.distance && area < best.area)))
    ) {
      best = { id: candidate.id, distance, area, priority };
    }
  }
  return best?.id;
}

export interface AttachmentTargetContext {
  project: Pick<FactoryProject, "nodes" | "storages" | "edges">;
  itemId: string;
  currentParentId?: string;
  landing: string | undefined;
  carried: ReadonlySet<string>;
  inkIds: ReadonlySet<string>;
  pocketIdSet: ReadonlySet<string>;
  ownerOf: (id: string) => string | undefined;
  geometryById: ReadonlyMap<string, CardAttachmentRect>;
  rect: CardAttachmentRect;
  pointer?: { x: number; y: number };
  maxGap: number;
}

/** Resolve the card a drop would attach to, using the same rule for preview and commit. */
export function findAttachmentTarget({
  project,
  itemId,
  currentParentId,
  landing,
  carried,
  inkIds,
  pocketIdSet,
  ownerOf,
  geometryById,
  rect,
  pointer,
  maxGap,
}: AttachmentTargetContext): string | undefined {
  const cards = new Map(cardsOf(project).map((card) => [card.id, card] as const));
  const suppliers = new Set<string>();
  const consumers = new Set<string>();
  for (const edge of project.edges) {
    if (edge.target === itemId) suppliers.add(edge.source);
    if (edge.source === itemId) consumers.add(edge.target);
  }
  const candidates = [...geometryById.entries()]
    .filter(([id, geometry]) => {
      if (
        (carried.has(id) && id !== currentParentId) ||
        inkIds.has(id) ||
        pocketIdSet.has(id) ||
        ownerOf(id) !== landing ||
        !canAttachCardWith(itemId, id, (id) => cards.get(id)) ||
        geometry.width <= 0 ||
        geometry.height <= 0
      ) {
        return false;
      }
      return true;
    })
    .map(([id, geometry]) => ({
      id,
      rect: geometry,
      priority: suppliers.has(id) ? 0 : consumers.has(id) ? 1 : 2,
    }));
  const pointerTarget = pointer
    ? [...candidates]
        .sort(
          (left, right) =>
            (left.priority ?? 2) - (right.priority ?? 2) ||
            left.rect.width * left.rect.height - right.rect.width * right.rect.height,
        )
        .find(
          ({ rect: candidate }) =>
            pointer.x >= candidate.x &&
            pointer.x <= candidate.x + candidate.width &&
            pointer.y >= candidate.y &&
            pointer.y <= candidate.y + candidate.height,
        )?.id
    : undefined;
  if (rect.width <= 0 || rect.height <= 0) return pointerTarget;
  const nearestTarget = nearestAdjacentCard(rect, candidates, maxGap);
  if (!nearestTarget) return pointerTarget;
  if (!pointerTarget) return nearestTarget;
  const priorityById = new Map(
    candidates.map((candidate) => [candidate.id, candidate.priority ?? 2]),
  );
  return (priorityById.get(pointerTarget) ?? 2) < (priorityById.get(nearestTarget) ?? 2)
    ? pointerTarget
    : nearestTarget;
}

/** Attach or detach one card without moving it on screen. */
export function setCardAttachment(
  project: FactoryProject,
  itemId: string,
  parentId?: string,
): FactoryProject {
  const item = cardById(project, itemId);
  if (!item || item.parentId === parentId) return project;
  if (parentId !== undefined && !canAttachCard(project, itemId, parentId)) return project;

  const absoluteById = new Map(
    cardsOf(project).map((card) => [card.id, absoluteCardPosition(project, card)]),
  );
  const absolute = absoluteById.get(itemId)!;
  const position = relativeCardPosition(project, item, absolute, parentId);
  const parent = parentId === undefined ? undefined : cardById(project, parentId);
  const writeCard = (
    current: FactoryProject,
    id: string,
    patch: { parentId?: string; pocketId?: string; position?: CardPosition },
  ): FactoryProject => ({
    ...current,
    nodes: current.nodes.map((card) => (card.id === id ? { ...card, ...patch } : card)),
    storages: current.storages?.map((card) => (card.id === id ? { ...card, ...patch } : card)),
  });
  let result = writeCard(project, itemId, {
    parentId,
    pocketId: parent?.pocketId ?? item.pocketId,
    position,
  });

  // Changing a parent's coordinate space must not move its children. Write
  // descendants parents-first, preserving every one of their old screen spots.
  const descendants = attachmentDescendantIds(project, itemId);
  const ordered = orderWithParents(cardsOf(result).filter((card) => descendants.has(card.id)));
  for (const card of ordered) {
    const current = cardById(result, card.id);
    const oldAbsolute = absoluteById.get(card.id);
    if (!current || !oldAbsolute) continue;
    const nextPosition = relativeCardPosition(result, current, oldAbsolute, current.parentId);
    if (nextPosition.x === current.position.x && nextPosition.y === current.position.y) continue;
    result = writeCard(result, card.id, { position: nextPosition });
  }
  return result;
}

/** Detach the selected cards, preserving their current screen positions. */
export function detachCardAttachments(
  project: FactoryProject,
  ids: ReadonlySet<string>,
): FactoryProject {
  let result = project;
  for (const card of cardsOf(project)) {
    if (ids.has(card.id) && card.parentId !== undefined) {
      result = setCardAttachment(result, card.id, undefined);
    }
  }
  return result;
}

/** Detach every card, preserving each card's current screen position. */
export function detachAllCardAttachments(project: FactoryProject): FactoryProject {
  let result = project;
  for (const card of cardsOf(project)) {
    if (card.parentId !== undefined) {
      result = setCardAttachment(result, card.id, undefined);
    }
  }
  return result;
}

/** Detach cards whose parent was deleted, preserving their screen position. */
export function detachCardsFromDeleted(
  project: FactoryProject,
  deletedIds: ReadonlySet<string>,
): FactoryProject {
  let result = project;
  for (const card of cardsOf(project)) {
    if (card.parentId !== undefined && deletedIds.has(card.parentId)) {
      result = setCardAttachment(result, card.id, undefined);
    }
  }
  return result;
}

/** Repair dangling, cross-board and cyclic attachment references on load. */
export function repairCardAttachments(project: FactoryProject): FactoryProject {
  let result = project;
  const count = cardsOf(project).length;
  for (let pass = 0; pass < count; pass += 1) {
    let changed = false;
    for (const card of cardsOf(result)) {
      if (card.parentId !== undefined && !canAttachCard(result, card.id, card.parentId)) {
        const next = setCardAttachment(result, card.id, undefined);
        if (next !== result) {
          result = next;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return result;
}

/** Every card below `rootId` in the attachment tree. */
export function attachmentDescendantIds(
  project: Pick<FactoryProject, "nodes" | "storages">,
  rootId: string,
): Set<string> {
  const children = new Map<string, string[]>();
  for (const card of cardsOf(project)) {
    if (card.parentId === undefined) continue;
    const siblings = children.get(card.parentId);
    if (siblings) siblings.push(card.id);
    else children.set(card.parentId, [card.id]);
  }
  const descendants = new Set<string>();
  const queue = [rootId];
  while (queue.length > 0) {
    const parentId = queue.pop()!;
    for (const childId of children.get(parentId) ?? []) {
      if (!descendants.has(childId)) {
        descendants.add(childId);
        queue.push(childId);
      }
    }
  }
  return descendants;
}

/** Wires between a card and its attachment parent are represented by the join. */
export function attachedEdgeIds(
  project: Pick<FactoryProject, "nodes" | "storages" | "edges">,
): Set<string> {
  const parents = new Map(cardsOf(project).map((card) => [card.id, card.parentId]));
  return new Set(
    project.edges
      .filter(
        (edge) =>
          parents.get(edge.source) === edge.target || parents.get(edge.target) === edge.source,
      )
      .map((edge) => edge.id),
  );
}

/**
 * Stable parents-before-children ordering for React Flow. Independent nodes
 * keep their original order; attachment and board parent chains are both
 * understood because both use the flow node's `parentId` field.
 */
export function orderWithParents<T extends { id: string; parentId?: string }>(items: T[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const depth = (item: T): number => {
    let result = 0;
    const seen = new Set<string>([item.id]);
    let parentId = item.parentId;
    while (parentId !== undefined && byId.has(parentId) && !seen.has(parentId)) {
      seen.add(parentId);
      result += 1;
      parentId = byId.get(parentId)?.parentId;
    }
    return result;
  };
  return items
    .map((item, index) => ({ item, index, depth: depth(item) }))
    .sort((left, right) => left.depth - right.depth || left.index - right.index)
    .map(({ item }) => item);
}
