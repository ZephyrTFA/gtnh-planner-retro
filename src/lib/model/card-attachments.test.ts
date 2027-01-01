import { describe, expect, it } from "vitest";
import { createEmptyProject } from "@/examples";
import type { FactoryNode, FactoryProject } from "./types";
import {
  absoluteCardPosition,
  attachedEdgeIds,
  canAttachCard,
  findAttachmentTarget,
  nearestAdjacentCard,
  orderWithParents,
  repairCardAttachments,
  setCardAttachment,
} from "./card-attachments";

function node(id: string, x: number, y: number, parentId?: string): FactoryNode {
  return {
    id,
    recipeId: id,
    machineCount: 1,
    parallel: 1,
    overclockTier: "LV",
    enabled: true,
    position: { x, y },
    ...(parentId ? { parentId } : undefined),
  };
}

function project(nodes: FactoryNode[]): FactoryProject {
  return { ...createEmptyProject(), nodes };
}

describe("card attachments", () => {
  it("keeps the card in place when attaching and detaching it", () => {
    const original = project([node("a", 100, 100), node("b", 300, 160)]);
    const attached = setCardAttachment(original, "b", "a");

    expect(attached.nodes[1]).toMatchObject({ parentId: "a", position: { x: 200, y: 60 } });
    expect(absoluteCardPosition(attached, attached.nodes[1]!)).toEqual({ x: 300, y: 160 });

    const detached = setCardAttachment(attached, "b");
    expect(detached.nodes[1]).toMatchObject({ parentId: undefined, position: { x: 300, y: 160 } });
  });

  it("rejects a cycle and hides only wires between attached cards", () => {
    const original = project([node("a", 0, 0), node("b", 400, 0), node("c", 800, 0)]);
    const attached = setCardAttachment(original, "b", "a");
    expect(canAttachCard(attached, "a", "b")).toBe(false);
    const cyclic = setCardAttachment(attached, "a", "b");
    expect(cyclic).toBe(attached);

    const withEdges: FactoryProject = {
      ...attached,
      edges: [
        { id: "joined", source: "a", target: "b", resourceKind: "item", resourceId: "dust" },
        { id: "ordinary", source: "b", target: "c", resourceKind: "item", resourceId: "dust" },
      ],
    };
    expect([...attachedEdgeIds(withEdges)]).toEqual(["joined"]);
  });

  it("repairs dangling and cyclic references without moving cards", () => {
    const original = project([
      node("a", 0, 0, "b"),
      node("b", 400, 0, "a"),
      node("c", 800, 0, "missing"),
    ]);
    const before = original.nodes.map((entry) => absoluteCardPosition(original, entry));
    const repaired = repairCardAttachments(original);
    expect(
      repaired.nodes.every(
        (entry) => entry.parentId === undefined || canAttachCard(repaired, entry.id, entry.parentId),
      ),
    ).toBe(true);
    expect(repaired.nodes.some((entry) => entry.parentId === undefined)).toBe(true);
    expect(repaired.nodes.map((entry) => absoluteCardPosition(repaired, entry))).toEqual(before);
  });

  it("finds a card next to the landed rectangle, not the pointer", () => {
    const landed = { x: 380, y: 0, width: 380, height: 160 };
    const candidates = [
      { id: "parent", rect: { x: 0, y: 0, width: 380, height: 160 } },
      { id: "far", rect: { x: 1000, y: 0, width: 380, height: 160 } },
    ];
    expect(nearestAdjacentCard(landed, candidates, 20)).toBe("parent");
    expect(nearestAdjacentCard({ ...landed, x: 400 }, candidates, 20)).toBeUndefined();
  });

  it("chooses the nearest adjacent card and breaks ties by area", () => {
    const landed = { x: 400, y: 0, width: 100, height: 100 };
    const candidates = [
      { id: "large", rect: { x: 500, y: 0, width: 200, height: 200 } },
      { id: "small", rect: { x: 500, y: 0, width: 100, height: 100 } },
      { id: "near", rect: { x: 450, y: 0, width: 50, height: 100 } },
    ];
    expect(nearestAdjacentCard(landed, candidates, 20)).toBe("near");
    expect(nearestAdjacentCard(landed, candidates.slice(0, 2), 20)).toBe("small");
  });

  it("prefers suppliers, then consumers, then unrelated cards", () => {
    const original = {
      ...project([
        node("item", 200, 0),
        node("supplier", 0, 0),
        node("consumer", 0, 0),
        node("other", 300, 0),
      ]),
      edges: [
        {
          id: "supply",
          source: "supplier",
          target: "item",
          resourceKind: "item" as const,
          resourceId: "dust",
        },
        {
          id: "consume",
          source: "item",
          target: "consumer",
          resourceKind: "item" as const,
          resourceId: "dust",
        },
      ],
    };
    const geometryById = new Map([
      ["other", { x: 300, y: 0, width: 100, height: 100 }],
      ["consumer", { x: 0, y: 0, width: 100, height: 100 }],
      ["supplier", { x: 0, y: 0, width: 100, height: 100 }],
    ]);
    const context = {
      project: original,
      itemId: "item",
      landing: undefined,
      carried: new Set(["item"]),
      inkIds: new Set<string>(),
      pocketIdSet: new Set<string>(),
      ownerOf: () => undefined,
      geometryById,
      rect: { x: 200, y: 0, width: 100, height: 100 },
      maxGap: 200,
    };

    expect(findAttachmentTarget(context)).toBe("supplier");
    expect(
      findAttachmentTarget({
        ...context,
        geometryById: new Map([
          ["other", geometryById.get("other")!],
          ["consumer", geometryById.get("consumer")!],
        ]),
      }),
    ).toBe("consumer");
    expect(
      findAttachmentTarget({
        ...context,
        geometryById: new Map([["other", geometryById.get("other")!]]),
      }),
    ).toBe("other");
    expect(
      findAttachmentTarget({
        ...context,
        rect: { x: 0, y: 0, width: 0, height: 0 },
        pointer: { x: 50, y: 50 },
      }),
    ).toBe("supplier");
    expect(
      findAttachmentTarget({
        ...context,
        geometryById: new Map([
          ["other", geometryById.get("other")!],
          ["supplier", geometryById.get("supplier")!],
        ]),
        pointer: { x: 50, y: 50 },
      }),
    ).toBe("supplier");
  });

  it("uses the landed rectangle for the shared preview and drop target", () => {
    const original = project([node("a", 0, 0), node("b", 500, 0)]);
    const context = {
      project: original,
      itemId: "b",
      landing: undefined,
      carried: new Set(["b"]),
      inkIds: new Set<string>(),
      pocketIdSet: new Set<string>(),
      ownerOf: () => undefined,
      geometryById: new Map([
        ["a", { x: 0, y: 0, width: 380, height: 160 }],
        ["b", { x: 500, y: 0, width: 380, height: 160 }],
      ]),
      rect: { x: 380, y: 0, width: 380, height: 160 },
      maxGap: 20,
    };
    expect(findAttachmentTarget(context)).toBe("a");
    expect(findAttachmentTarget({ ...context, rect: { ...context.rect, x: 400 } })).toBeUndefined();
  });

  it("orders parents before children without reordering independent cards", () => {
    const ordered = orderWithParents([
      { id: "child", parentId: "parent" },
      { id: "independent" },
      { id: "parent" },
    ]);
    expect(ordered.map((entry) => entry.id)).toEqual(["independent", "parent", "child"]);
  });
});
