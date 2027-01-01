import { describe, expect, it } from "vitest";
import {
  PROJECT_SCHEMA_VERSION,
  type FactoryNode,
  type FactoryProject,
  type Recipe,
} from "@/lib/model/types";
import { calculateThroughput } from "./throughput";
import { getEuWireSupplyPerSecond } from "./eu-power";
import { useFactoryStore } from "@/store/factory-store";

function machineRecipe(): Recipe {
  return {
    id: "machine",
    name: "Machine",
    machineType: "Test Machine",
    minimumTier: "LV",
    durationTicks: 20,
    eut: 32,
    inputs: [],
    outputs: [{ kind: "item", id: "dust", amount: 1, displayName: "Dust" }],
  };
}

function generatorRecipe(id: string, euPerSecond: number): Recipe {
  return {
    id,
    name: id,
    kind: "custom",
    machineType: "Generator",
    minimumTier: "NONE",
    durationTicks: 20,
    eut: 0,
    inputs: [{ kind: "fluid", id: "fuel", amount: 10, displayName: "Fuel" }],
    outputs: [{ kind: "power", id: "eu", amount: euPerSecond, displayName: "EU", byproduct: true }],
    power: { sourceId: "test-generator", euPerTick: euPerSecond / 20, stats: [] },
  };
}

function node(id: string, recipeId: string): FactoryNode {
  return {
    id,
    recipeId,
    machineCount: 1,
    parallel: 1,
    overclockTier: "LV",
    enabled: true,
    position: { x: 0, y: 0 },
  };
}

function wire(
  source: string,
  target: string,
  resourceKind: "fluid" | "item" | "power",
  resourceId: string,
) {
  return { id: `${source}-${target}-${resourceKind}`, source, target, resourceKind, resourceId };
}

function project(over: Partial<FactoryProject>): FactoryProject {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: "eu-power-test",
    name: "EU power test",
    recipes: [],
    nodes: [],
    edges: [],
    fuelProfiles: [],
    ...over,
  } as FactoryProject;
}

describe("EU generator wiring", () => {
  it("solves generator count and fuel from the EU demanded by machines", () => {
    const result = calculateThroughput(
      project({
        solveMode: true,
        recipes: [machineRecipe(), generatorRecipe("gen", 320)],
        nodes: [node("machine", "machine"), node("gen", "gen")],
        storages: [
          { id: "fuel", kind: "fluid", resourceId: "fuel", position: { x: 0, y: 0 } },
          {
            id: "product",
            kind: "item",
            resourceId: "dust",
            position: { x: 0, y: 0 },
            targetPerSecond: 2,
          },
        ],
        edges: [
          wire("fuel", "gen", "fluid", "fuel"),
          wire("gen", "machine", "power", "eu"),
          wire("machine", "product", "item", "dust"),
        ],
      }),
      { generatedAt: "fixed" },
    );

    expect(result.nodes.machine.theoreticalMachinesRequired).toBeCloseTo(2, 5);
    expect(result.nodes.gen.theoreticalMachinesRequired).toBeCloseTo(4, 5);
    expect(result.nodes.gen.inputs["fluid:fuel"]?.amountPerSecond).toBeCloseTo(40, 4);
    expect(result.nodes.machine.inputs["power:eu"]?.amountPerSecond).toBeCloseTo(1280, 4);
    expect(result.resources["power:eu"]).toBeUndefined();
  });

  it("leaves an unwired machine without an EU input flow", () => {
    const result = calculateThroughput(
      project({
        recipes: [machineRecipe()],
        nodes: [node("machine", "machine")],
        storages: [{ id: "product", kind: "item", resourceId: "dust", position: { x: 0, y: 0 } }],
        edges: [wire("machine", "product", "item", "dust")],
      }),
      { generatedAt: "fixed" },
    );

    expect(result.nodes.machine.inputs["power:eu"]).toBeUndefined();
    expect(result.nodes.machine.utilization).toBeCloseTo(1, 5);
  });

  it("shares one generator across multiple machines", () => {
    const result = calculateThroughput(
      project({
        solveMode: true,
        recipes: [machineRecipe(), generatorRecipe("gen", 320)],
        nodes: [node("machine-a", "machine"), node("machine-b", "machine"), node("gen", "gen")],
        storages: [
          { id: "fuel", kind: "fluid", resourceId: "fuel", position: { x: 0, y: 0 } },
          {
            id: "product-a",
            kind: "item",
            resourceId: "dust",
            position: { x: 0, y: 0 },
            targetPerSecond: 1,
          },
          {
            id: "product-b",
            kind: "item",
            resourceId: "dust",
            position: { x: 0, y: 0 },
            targetPerSecond: 1,
          },
        ],
        edges: [
          wire("fuel", "gen", "fluid", "fuel"),
          wire("gen", "machine-a", "power", "eu"),
          wire("gen", "machine-b", "power", "eu"),
          wire("machine-a", "product-a", "item", "dust"),
          wire("machine-b", "product-b", "item", "dust"),
        ],
      }),
      { generatedAt: "fixed" },
    );

    expect(result.nodes.gen.theoreticalMachinesRequired).toBeCloseTo(4, 5);
    expect(result.nodes["machine-a"].inputs["power:eu"]?.amountPerSecond).toBeCloseTo(640, 4);
    expect(result.nodes["machine-b"].inputs["power:eu"]?.amountPerSecond).toBeCloseTo(640, 4);
  });

  it.each([
    { name: "voltage tier", euPerSecond: 640, stalled: true },
    { name: "amperage", euPerSecond: 2560, stalled: true },
    { name: "sufficient supply", euPerSecond: 10240, stalled: false },
  ])("respects $name in Build mode", ({ euPerSecond, stalled }) => {
    const recipe: Recipe = {
      id: "lcr",
      name: "LCR",
      machineType: "Large Chemical Reactor",
      minimumTier: "HV",
      durationTicks: 400,
      eut: 480,
      inputs: [],
      outputs: [{ kind: "item", id: "dust", amount: 1, displayName: "Dust" }],
    };
    const result = calculateThroughput(
      project({
        recipes: [recipe, generatorRecipe("gen", euPerSecond)],
        nodes: [
          { ...node("machine", "lcr"), overclockTier: "MV", energyHatches: 2 },
          node("gen", "gen"),
        ],
        storages: [
          { id: "fuel", kind: "fluid", resourceId: "fuel", position: { x: 0, y: 0 } },
          {
            id: "product",
            kind: "item",
            resourceId: "dust",
            position: { x: 0, y: 0 },
            drainMode: "trash",
          },
        ],
        edges: [
          wire("fuel", "gen", "fluid", "fuel"),
          wire("gen", "machine", "power", "eu"),
          wire("machine", "product", "item", "dust"),
        ],
      }),
      { generatedAt: "fixed" },
    );

    expect(result.nodes.machine.powerStalled).toBe(stalled);
    if (stalled) {
      expect(result.nodes.machine.utilization).toBe(0);
    } else {
      expect(result.nodes.machine.utilization).toBeGreaterThan(0);
      expect(result.nodes.machine.inputs["power:eu"]?.amountPerSecond).toBeGreaterThan(0);
    }
  });

  it("does not overclock a machine when an EU drawer supplies its power", () => {
    const ebf: Recipe = {
      ...machineRecipe(),
      id: "ebf",
      machineType: "Blast Furnace",
      minimumTier: "MV",
      durationTicks: 100,
      eut: 120,
      outputs: [{ kind: "item", id: "steel", amount: 1, displayName: "Steel" }],
    };
    const result = calculateThroughput(
      project({
        recipes: [ebf],
        nodes: [
          {
            ...node("machine", "ebf"),
            overclockTier: "MV",
            hatchVoltageTier: "MV",
            hatchAmps: 1,
            powerEuT: 128,
          },
        ],
        storages: [
          { id: "eu", kind: "power", resourceId: "eu", position: { x: 0, y: 0 } },
          {
            id: "product",
            kind: "item",
            resourceId: "steel",
            position: { x: 0, y: 0 },
            drainMode: "trash",
          },
        ],
        edges: [wire("eu", "machine", "power", "eu"), wire("machine", "product", "item", "steel")],
      }),
      { generatedAt: "fixed" },
    );

    expect(result.nodes.machine.outputs["item:steel"]?.amountPerSecond).toBeCloseTo(0.2, 5);
    expect(result.nodes.machine.inputs["power:eu"]?.amountPerSecond).toBeCloseTo(2400, 5);
  });

  it("connects a generator EU output to a machine EU input", () => {
    useFactoryStore.getState().setProject(
      project({
        recipes: [machineRecipe(), generatorRecipe("gen", 320)],
        nodes: [node("machine", "machine"), node("gen", "gen")],
      }),
    );
    useFactoryStore.getState().connectNodes("gen", "machine", {
      kind: "power",
      id: "eu",
      displayName: "EU",
      sourceHandle: "output:power:eu",
      targetHandle: "input:power:eu",
    });

    expect(useFactoryStore.getState().project.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "gen",
          target: "machine",
          resourceKind: "power",
          resourceId: "eu",
        }),
      ]),
    );
  });

  it("allows lower tier EU into higher tier machines and rejects the reverse", () => {
    const higherMachine: Recipe = {
      ...machineRecipe(),
      id: "higher-machine",
      minimumTier: "HV",
      eut: 480,
    };
    const recipes = [
      machineRecipe(),
      higherMachine,
      generatorRecipe("lower-gen", 640),
      generatorRecipe("higher-gen", 10240),
    ];
    const nodes: FactoryNode[] = [
      node("lower-machine", "machine"),
      { ...node("higher-machine", "higher-machine"), overclockTier: "HV" },
      node("lower-gen", "lower-gen"),
      node("higher-gen", "higher-gen"),
    ];
    const connection = {
      kind: "power" as const,
      id: "eu",
      displayName: "EU",
      sourceHandle: "output:power:eu",
      targetHandle: "input:power:eu",
    };

    useFactoryStore.getState().setProject(project({ recipes, nodes }));
    useFactoryStore.getState().connectNodes("lower-gen", "higher-machine", connection);
    expect(useFactoryStore.getState().project.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "lower-gen", target: "higher-machine" }),
      ]),
    );

    useFactoryStore.getState().setProject(project({ recipes, nodes }));
    useFactoryStore.getState().connectNodes("higher-gen", "lower-machine", connection);
    expect(useFactoryStore.getState().project.edges).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "higher-gen", target: "lower-machine" }),
      ]),
    );

    const incompatible = project({
      recipes,
      nodes,
      edges: [wire("higher-gen", "lower-machine", "power", "eu")],
    });
    expect(getEuWireSupplyPerSecond(incompatible, "lower-machine")).toBe(0);
  });

  it("uses summed hatch voltage for multiblock EU connections", () => {
    const recipe: Recipe = {
      id: "lcr",
      name: "LCR",
      machineType: "Large Chemical Reactor",
      minimumTier: "HV",
      durationTicks: 400,
      eut: 480,
      inputs: [],
      outputs: [],
    };
    const generator = generatorRecipe("gen", 10240);
    const connect = (hatches: number) => {
      useFactoryStore.getState().setProject(
        project({
          recipes: [recipe, generator],
          nodes: [
            { ...node("machine", "lcr"), overclockTier: "MV", energyHatches: hatches },
            node("gen", "gen"),
          ],
        }),
      );
      useFactoryStore.getState().connectNodes("gen", "machine", {
        kind: "power",
        id: "eu",
        displayName: "EU",
        sourceHandle: "output:power:eu",
        targetHandle: "input:power:eu",
      });
      return useFactoryStore.getState().project.edges;
    };

    expect(connect(1)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ source: "gen", target: "machine" })]),
    );
    expect(connect(2)).toEqual(
      expect.arrayContaining([expect.objectContaining({ source: "gen", target: "machine" })]),
    );
  });
});
