import { describe, expect, it } from "vitest";
import { createEmptyProject } from "@/examples";
import type { FactoryNode, FactoryProject } from "./types";
import {
  absoluteCardPosition,
  attachedEdgeIds,
  canAttachCard,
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

  it("orders parents before children without reordering independent cards", () => {
    const ordered = orderWithParents([
      { id: "child", parentId: "parent" },
      { id: "independent" },
      { id: "parent" },
    ]);
    expect(ordered.map((entry) => entry.id)).toEqual(["independent", "parent", "child"]);
  });
});
