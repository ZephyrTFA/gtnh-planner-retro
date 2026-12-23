import { describe, expect, it } from "vitest";
import type { FactoryProject, Recipe } from "@/lib/model/types";
import { applyRecipeInputOverrides } from "@/lib/model/recipe-input-overrides";
import { normalizeLoadedProject } from "@/lib/model/project-normalize";
import {
  CROP_HARVESTER_INDUSTRIAL_FARM_ID,
  CROP_HARVESTER_MANAGER_ID,
  cropsNhCropsPerMachine,
  cropsNhEnvironmentFromTiers,
  cropsNhHarvestTicks,
  cropsNhHarvesterEnvironment,
  cropsNhHarvesterFromTiers,
  cropsNhSeedBedConsumption,
  cropsNhSupplyPerCrop,
  cropFertilizerLineForNode,
  enrichPassiveProductionRecipe,
  getCropsNhStats,
  withCropFertilizerSupply,
} from "@/lib/model/passive-production";

/**
 * The crop card's opt-in fluid supply, against cropsnh-2.0.140.jar:
 * `MTEIndustrialFarm.checkProcessingFarmMode` (a 100-tick cycle needing
 * `BlockSeedBed` consumption x 2^overclocks of each fluid's potency) and
 * `MTECropManager` with `TileEntityCropSticks` (a stick drops one water and
 * one fertilizer per 256-tick growth tick, which is all the manager refills).
 * Fluid potencies are `PotencyLoader.postInit`.
 */
function farmSetup(tiers: Record<string, string>) {
  return cropsNhHarvesterFromTiers(tiers, CROP_HARVESTER_INDUSTRIAL_FARM_ID);
}

function managerSetup(tiers: Record<string, string>) {
  return cropsNhHarvesterFromTiers(tiers, CROP_HARVESTER_MANAGER_ID);
}

function fluidInput(recipe: Recipe, id: string) {
  return recipe.inputs.find((input) => input.kind === "fluid" && input.id === id);
}

describe("BlockSeedBed consumption", () => {
  it("is ceil(capacity * 25/64) of both fluids per farm cycle", () => {
    expect(cropsNhSeedBedConsumption(2)).toBe(88);
    expect(cropsNhSeedBedConsumption(3)).toBe(142);
    expect(cropsNhSeedBedConsumption(7)).toBe(479);
    expect(cropsNhSeedBedConsumption(13)).toBe(1360);
  });
});

describe("Industrial Farm supply", () => {
  it("drinks water and fertilizer by default", () => {
    const setup = farmSetup({ cropSeedBedTier: "2" });
    const demand = cropsNhSupplyPerCrop(setup, {});
    expect(demand.water?.id).toBe("water");
    expect(demand.waterPerCrop).toBeCloseTo(88 / 5 / 225, 12);
    // The +10 food the card shows comes from this line, module or no module.
    expect(demand.fertilizer?.id).toBe("cropsnh.fertilizer");
    expect(demand.fertilizerPerCrop * 225).toBeCloseTo(88 / 5, 10);
    // Fertilizer keeps its off setting; water does not.
    expect(
      cropsNhSupplyPerCrop(setup, { cropFertilizerSupply: "none" }).fertilizerPerCrop,
    ).toBe(0);
    expect(
      cropsNhSupplyPerCrop(setup, { cropWaterSupply: "none" }).water?.id,
    ).toBe("water");
  });

  it("drinks its seed bed's whole cycle share spread over the crops it holds", () => {
    const setup = farmSetup({ cropSeedBedTier: "2" });
    const demand = cropsNhSupplyPerCrop(setup, { cropWaterSupply: "water" });
    // 88 potency per 100 ticks over 225 crop positions.
    expect(cropsNhCropsPerMachine(setup)).toBe(225);
    expect(demand.waterPerCrop).toBeCloseTo(88 / 5 / 225, 12);
    // The whole farm, at 17.6 L/s.
    expect(demand.waterPerCrop * 225).toBeCloseTo(17.6, 10);
  });

  it("keeps a plan that already refused fertilizer refusing it", () => {
    const setup = farmSetup({ cropSeedBedTier: "2", cropIfFertilized: "no" });
    const demand = cropsNhSupplyPerCrop(setup, { cropSeedBedTier: "2", cropIfFertilized: "no" });
    // Before the knob existed, `Fert: None` was how a player said there is no
    // fertilizer line, so it stands in for the missing key.
    expect(demand.fertilizer).toBeUndefined();
    expect(demand.fertilizerPerCrop).toBe(0);
  });

  it("doubles the drink with every overclock rung, next to its output", () => {
    const setup = farmSetup({ cropSeedBedTier: "7", cropIfOverclocks: "3" });
    const demand = cropsNhSupplyPerCrop(setup, { cropWaterSupply: "water" });
    const whole = demand.waterPerCrop * cropsNhCropsPerMachine(setup);
    expect(whole).toBeCloseTo((Math.ceil(479 * 8) / 5), 10);
  });

  it("goes half as deep on distilled water and a tenth on enriched fertilizer", () => {
    const setup = farmSetup({ cropSeedBedTier: "2" });
    const plain = cropsNhSupplyPerCrop(setup, { cropWaterSupply: "water" });
    const distilled = cropsNhSupplyPerCrop(setup, { cropWaterSupply: "distilled" });
    expect(distilled.waterPerCrop).toBeCloseTo(plain.waterPerCrop / 2, 12);
    const enriched = cropsNhSupplyPerCrop(setup, { cropFertilizerSupply: "enriched" });
    expect(enriched.fertilizerPerCrop).toBeCloseTo(plain.waterPerCrop / 10, 12);
  });

  it("forces enriched fertilizer at potency 1 once a Fertilizer Unit is built", () => {
    const unit = farmSetup({ cropSeedBedTier: "2", cropIfFertilizerUnits: "1" });
    const demand = cropsNhSupplyPerCrop(unit, { cropFertilizerSupply: "fertilizer" });
    // The unit's registry knows enriched alone, and its selector is locked to
    // that fluid rather than leaving a plain-fertilizer choice to fail.
    expect(demand.fertilizer?.id).toBe("cropsnh.enrichedfertilizer");
    expect(demand.fertilizerPerCrop * 225).toBeCloseTo(88 / 5, 10);
    expect(demand.unitRefusesFertilizer).toBe(false);
  });
});

describe("Crop Manager supply", () => {
  it("drinks exactly what its crop sticks decay", () => {
    const setup = managerSetup({ cropManagerTier: "1" });
    const demand = cropsNhSupplyPerCrop(setup, {
      cropWaterSupply: "water",
      cropFertilizerSupply: "fertilizer",
    });
    // One of each per 256-tick growth tick, per stick.
    expect(cropsNhCropsPerMachine(setup)).toBe(362);
    expect(demand.waterPerCrop).toBeCloseTo(20 / 256, 12);
    expect(demand.fertilizerPerCrop).toBeCloseTo(20 / 256, 12);
    // A full LV manager: 362 sticks at 28.28 L/s of each.
    expect(demand.waterPerCrop * 362).toBeCloseTo(28.28125, 10);
  });

  it("does not care how wet the crops are, only how many there are", () => {
    const setup = managerSetup({ cropManagerTier: "1" });
    const dry = cropsNhSupplyPerCrop(setup, { cropWaterSupply: "water" });
    const wet = cropsNhSupplyPerCrop(
      { ...setup },
      { cropWaterSupply: "water", cropWater: "100" },
    );
    expect(dry.waterPerCrop).toBe(wet.waterPerCrop);
  });
});

describe("an unwired fertilizer line", () => {
  const argentia = (): Recipe =>
    enrichPassiveProductionRecipe({
      id: "crop-feed",
      name: "Crop Farm: Argentia Leaf",
      kind: "crop_produce",
      category: "cropsnh-crop",
      machineType: "Crop Farm",
      minimumTier: "NONE",
      durationTicks: 256,
      eut: 0,
      inputs: [{ kind: "item", id: "seed", amount: 1, displayName: "Argentia Seeds" }],
      outputs: [
        { kind: "item", id: "cropsnh:materialleaf@26", amount: 2.29, displayName: "Argentia Leaf" },
      ],
      metadata: {
        cropsNh: {
          tier: 7,
          growthPoints: 1400,
          dropChance: 0.6983373,
          growthCycleTicks: 256,
          growthMultiplier: 1,
          drops: [{ id: "cropsnh:materialleaf@26", stackSize: 1, weight: 10000 }],
        },
      },
      source: { recipeMap: "Crop Farm" },
    });

  const project = (wired: boolean): FactoryProject =>
    ({
      schemaVersion: 1,
      id: "feed",
      name: "Feed",
      recipes: [argentia()],
      nodes: [
        {
          id: "n-crop",
          recipeId: "crop-feed",
          machineHandlerId: CROP_HARVESTER_INDUSTRIAL_FARM_ID,
          machineCount: 225,
          parallel: 1,
          overclockTier: "MV",
          enabled: true,
          position: { x: 0, y: 0 },
          machineConfigTiers: { cropSeedBedTier: "2" },
        },
      ],
      storages: wired
        ? [
            {
              id: "st-fert",
              kind: "fluid",
              resourceId: "cropsnh.fertilizer",
              displayName: "Fertilizer",
              position: { x: -400, y: 0 },
            },
          ]
        : [],
      edges: wired
        ? [
            {
              id: "e-fert",
              source: "st-fert",
              target: "n-crop",
              sourceHandle: "output:fluid:cropsnh.fertilizer",
              targetHandle: "input:fluid:cropsnh.fertilizer",
              resourceKind: "fluid",
              resourceId: "cropsnh.fertilizer",
              label: "Fertilizer",
            },
          ]
        : [],
      pockets: [],
      annotations: [],
      fuelProfiles: [],
    }) as unknown as FactoryProject;

  it("is read off the wires by the same question for card and solve", () => {
    const node = project(true).nodes[0]!;
    expect(cropFertilizerLineForNode(node, argentia(), project(true).edges)).toBe(true);
    expect(cropFertilizerLineForNode(node, argentia(), project(false).edges)).toBe(false);
    expect(withCropFertilizerSupply(project(true)).nodes[0]!.cropFertilizerSupplied).toBe(true);
    expect(withCropFertilizerSupply(project(false)).nodes[0]!.cropFertilizerSupplied).toBe(false);
  });

  it("treats an unwired optional line as infinite supply", () => {
    const tiers = { cropSeedBedTier: "2" };
    const setup = cropsNhHarvesterFromTiers(tiers, CROP_HARVESTER_INDUSTRIAL_FARM_ID);
    const env = cropsNhHarvesterEnvironment(setup, cropsNhEnvironmentFromTiers(tiers));
    expect(env.fertilizer).toBe(200);
    expect(cropsNhHarvestTicks(getCropsNhStats(argentia())!, env)).toBeGreaterThan(0);
  });

  it("can run without fertilizer when the off setting is selected", () => {
    const tiers = { cropSeedBedTier: "2", cropIfFertilized: "no" };
    const setup = cropsNhHarvesterFromTiers(tiers, CROP_HARVESTER_INDUSTRIAL_FARM_ID);
    const env = cropsNhHarvesterEnvironment(setup, cropsNhEnvironmentFromTiers(tiers));
    expect(env.fertilizer).toBe(0);
    // The crop still grows: the unfed score is the fed one minus the fertilizer
    // term, so the farm is slower rather than stopped.
    const stats = getCropsNhStats(argentia())!;
    const fed = cropsNhHarvesterEnvironment(
      cropsNhHarvesterFromTiers({ cropSeedBedTier: "2" }, CROP_HARVESTER_INDUSTRIAL_FARM_ID),
      cropsNhEnvironmentFromTiers(tiers),
    );
    const fedTicks = cropsNhHarvestTicks(stats, fed);
    const unfedTicks = cropsNhHarvestTicks(stats, env);
    expect(fedTicks).toBeGreaterThan(0);
    expect(unfedTicks).toBeGreaterThan(fedTicks);
    expect(Number.isFinite(unfedTicks)).toBe(true);
  });

  it("keeps the port and its nameplate rate when the line is unwired", () => {
    const node = {
      recipeInputOverrides: undefined,
      machineHandlerId: CROP_HARVESTER_INDUSTRIAL_FARM_ID,
      machineConfigTiers: { cropSeedBedTier: "2" },
      cropFertilizerSupplied: false,
    };
    const recipe = applyRecipeInputOverrides(argentia(), node);
    const fertilizer = recipe.inputs.find((input) => input.id === "cropsnh.fertilizer");
    expect(fertilizer).toBeDefined();
    expect(fertilizer?.amount).toBeGreaterThan(0);
    expect(fertilizer?.optional).toBe(true);
    expect(fertilizer?.tooltip?.at(-1)).toContain("infinite supply");
    // Wiring the line uses the same nameplate demand; the solver limits it to
    // the amount available on that line.
    const fed = applyRecipeInputOverrides(argentia(), { ...node, cropFertilizerSupplied: true });
    expect(
      fed.inputs.find((input) => input.id === "cropsnh.fertilizer")?.amount,
    ).toBe(fertilizer?.amount);
  });
});

describe("the crop card's input port", () => {
  const argentia = (): Recipe =>
    enrichPassiveProductionRecipe({
      id: "crop-test",
      name: "Crop Farm: Argentia Leaf",
      kind: "crop_produce",
      category: "cropsnh-crop",
      machineType: "Crop Farm",
      minimumTier: "NONE",
      durationTicks: 256,
      eut: 0,
      inputs: [{ kind: "item", id: "seed", amount: 1, displayName: "Argentia Seeds" }],
      outputs: [
        { kind: "item", id: "cropsnh:materialleaf@26", amount: 2.29, displayName: "Argentia Leaf" },
      ],
      metadata: {
        cropsNh: {
          tier: 7,
          growthPoints: 1400,
          dropChance: 0.6983373,
          growthCycleTicks: 256,
          growthMultiplier: 1,
          drops: [{ id: "cropsnh:materialleaf@26", stackSize: 1, weight: 10000 }],
        },
      },
      source: { recipeMap: "Crop Farm" },
    });

  it("adds no fluid input while both selects read none", () => {
    const recipe = applyRecipeInputOverrides(argentia(), {
      recipeInputOverrides: undefined,
      machineHandlerId: CROP_HARVESTER_MANAGER_ID,
      machineConfigTiers: {},
    });
    expect(recipe.inputs).toHaveLength(1);
  });

  it("makes both Industrial Farm fluids optional with the infinite-supply note", () => {
    const recipe = applyRecipeInputOverrides(argentia(), {
      recipeInputOverrides: undefined,
      machineHandlerId: CROP_HARVESTER_INDUSTRIAL_FARM_ID,
      machineConfigTiers: { cropSeedBedTier: "2" },
    });
    const water = fluidInput(recipe, "water");
    const fertilizer = recipe.inputs.find((input) => input.id === "cropsnh.fertilizer");
    expect(water?.optional).toBe(true);
    expect(fertilizer?.optional).toBe(true);
    expect(water?.tooltip?.at(-1)).toContain("infinite supply");
    expect(fertilizer?.tooltip?.at(-1)).toContain("infinite supply");
  });

  it("bills the drink over the card's own cycle, so the rate reads per second", () => {
    const node = {
      recipeInputOverrides: undefined,
      machineHandlerId: CROP_HARVESTER_MANAGER_ID,
      machineConfigTiers: { cropManagerTier: "1", cropWaterSupply: "water" },
    };
    const recipe = applyRecipeInputOverrides(argentia(), node);
    const water = fluidInput(recipe, "water");
    expect(water?.displayName).toBe("Water");
    // The default card runs one crop's harvest in 256 ticks, so one craft is
    // 12.8 s of drinking.
    expect(water?.amount).toBeCloseTo((20 / 256) * (256 / 20), 10);
    expect(water?.tooltip?.[0]).toContain("0.08");
  });

  it("is idempotent, so a second pass over the same recipe adds no port", () => {
    const once = applyRecipeInputOverrides(argentia(), {
      recipeInputOverrides: undefined,
      machineHandlerId: CROP_HARVESTER_MANAGER_ID,
      machineConfigTiers: { cropWaterSupply: "water" },
    });
    const twice = applyRecipeInputOverrides(once, {
      recipeInputOverrides: undefined,
      machineHandlerId: CROP_HARVESTER_MANAGER_ID,
      machineConfigTiers: { cropWaterSupply: "water" },
    });
    expect(twice.inputs.filter((input) => input.kind === "fluid")).toHaveLength(1);
  });

  it("keeps a saved water wire when the farm has no water off setting", () => {
    const project = (waterSupply: string, fertilizerSupply: string) =>
      normalizeLoadedProject({
        schemaVersion: 1,
        id: "crop-supply",
        name: "Crop supply",
        recipes: [argentia()],
        nodes: [
          {
            id: "n-crop",
            recipeId: "crop-test",
            machineHandlerId: CROP_HARVESTER_INDUSTRIAL_FARM_ID,
            machineCount: 10,
            parallel: 1,
            overclockTier: "MV",
            enabled: true,
            position: { x: 0, y: 0 },
            machineConfigTiers: {
              cropSeedBedTier: "2",
              cropWaterSupply: waterSupply,
              cropFertilizerSupply: fertilizerSupply,
            },
          },
        ],
        storages: [
          {
            id: "st-water",
            kind: "fluid",
            resourceId: "water",
            displayName: "Water",
            position: { x: -400, y: 0 },
          },
        ],
        edges: [
          {
            id: "e-water",
            source: "st-water",
            target: "n-crop",
            sourceHandle: "output:fluid:water",
            targetHandle: "input:fluid:water",
            resourceKind: "fluid",
            resourceId: "water",
            label: "Water",
          },
        ],
        pockets: [],
        annotations: [],
        fuelProfiles: [],
      } as unknown as FactoryProject);

    // The port the player opted into is real, so its wire survives the load.
    expect(project("water", "fertilizer").edges).toHaveLength(1);
    // Water has no off setting on the farm: a legacy `none` falls back to
    // normal water, while fertilizer can still be switched off.
    expect(project("none", "none").edges).toHaveLength(1);
  });
});
