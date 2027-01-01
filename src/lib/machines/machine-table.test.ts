import { describe, expect, it } from "vitest";
import {
  getMachineBehaviour,
  HEAT_OVERCLOCK,
  machineTableNameCollisions,
  machineTableNames,
  normalizeMachineName,
  OVERCLOCK,
  resolveCoefficient,
  resolveOverclockSpec,
  tstPowerTierCovering,
  tstPowerTierWithin,
} from "./machine-table";
import referenceCoefficients from "./__fixtures__/reference-coefficients.json";
import {
  buildMachineContext,
  getMachineDurationMultiplier,
  getMachineEutMultiplier,
  getMachineParallelMultiplier,
  getMachineStructuralParallels,
} from "@/lib/solver/machine-effects";
import { getOverclockedRecipeStats } from "@/lib/solver/overclock";
import {
  getRecipeCoilTierControl,
  getRecipeMachineConfigTierControls,
} from "@/lib/model/recipe-rules";
import type { MachineConfigControl, Recipe } from "@/lib/model/types";

interface ReferenceSample {
  voltageTier: number;
  choiceValue: number;
  speed: number | string;
  power: number | string;
  parallels: number | string;
  overclocker:
    | { kind: string; maxPerfect?: number | "inf"; maxNormal?: number | "inf"; multiplier?: number }
    | string
    | null;
}

interface ReferenceEntry {
  choiceKeys: string[];
  samples: ReferenceSample[];
}

function close(a: number, b: number, epsilon = 1e-9) {
  return Math.abs(a - b) <= epsilon * Math.max(1, Math.abs(a), Math.abs(b));
}

function resource() {
  return { kind: "item" as const, id: "x", amount: 1, consumed: false };
}

function coilControl(): MachineConfigControl {
  return {
    id: "heatingCoil",
    label: "Heating Coil",
    minimumKey: "cupronickel",
    tiers: [
      // Deliberately carrying the wrong scraped effects, to prove the table wins.
      {
        key: "cupronickel",
        label: "Cupronickel",
        heat: 1801,
        durationMultiplier: 99,
        resource: resource(),
      },
      {
        key: "kanthal",
        label: "Kanthal",
        heat: 2701,
        durationMultiplier: 99,
        resource: resource(),
      },
      {
        key: "nichrome",
        label: "Nichrome",
        heat: 3601,
        durationMultiplier: 99,
        resource: resource(),
      },
      { key: "tpv", label: "TPV-Alloy", heat: 4501, durationMultiplier: 99, resource: resource() },
    ],
  };
}

function pipeControl(): MachineConfigControl {
  return {
    id: "pipeCasing",
    label: "Pipe Casing",
    minimumKey: "bronze",
    tiers: [
      { key: "bronze", label: "Bronze", parallelMultiplier: 99, resource: resource() },
      { key: "steel", label: "Steel", parallelMultiplier: 99, resource: resource() },
      { key: "titanium", label: "Titanium", parallelMultiplier: 99, resource: resource() },
    ],
  };
}

const chemPlant = {
  machineType: "Chemical Plant",
  minimumTier: "HV",
  eut: 480,
  machineConfigControls: [coilControl(), pipeControl()],
} as unknown as Recipe;

describe("curated machine table", () => {
  it("is keyed by our names and by the reference's names", () => {
    // GT++'s chem plant on its own map; GT Not Leisure's same-named one runs the LCR map.
    const chemPlant = (recipeMap: string) =>
      resolveOverclockSpec(getMachineBehaviour("ExxonMobil Chemical Plant")!, { tier: () => 0, value: () => 0, voltageTier: 3, recipeMap });
    expect(getMachineBehaviour("Chemical Plant")).toBe(getMachineBehaviour("ExxonMobil Chemical Plant"));
    expect(chemPlant("Chemical Plant")).toEqual(OVERCLOCK.normal());
    expect(chemPlant("Large Chemical Reactor")).toEqual(OVERCLOCK.perfect());
    expect(getMachineBehaviour("Blast Furnace")?.overclock).toBe(HEAT_OVERCLOCK);
    expect(getMachineBehaviour("Electric Blast Furnace")?.overclock).toBe(HEAT_OVERCLOCK);
    expect(getMachineBehaviour("Large Chemical Reactor")?.overclock).toEqual(OVERCLOCK.perfect());
  });

  it("overrides the effects the dataset scraped off tooltips", () => {
    const node = {
      overclockTier: "IV",
      coilTier: "tpv",
      machineConfigTiers: { pipeCasing: "titanium" },
    };

    // The controls above claim a 99x duration and 99 parallels. The table's
    // numbers are the ones that count: TPV coils are 200% speed, titanium pipe
    // casings are six parallels.
    expect(getMachineDurationMultiplier(chemPlant, node)).toBeCloseTo(0.5, 10);
    expect(getMachineParallelMultiplier(chemPlant, node)).toBe(6);
    expect(getMachineEutMultiplier(chemPlant, node)).toBe(1);
  });

  it("reads coil and pipe casing tiers as zero-based indices", () => {
    const bronzeCupronickel = {
      overclockTier: "IV",
      coilTier: "cupronickel",
      machineConfigTiers: { pipeCasing: "bronze" },
    };

    // Cupronickel is 50% speed, so the recipe takes twice as long.
    expect(getMachineDurationMultiplier(chemPlant, bronzeCupronickel)).toBeCloseTo(2, 10);
    expect(getMachineParallelMultiplier(chemPlant, bronzeCupronickel)).toBe(2);
  });

  it("offers the Chemical Plant's coil when the dataset scraped none", () => {
    // The 2.9 dataset carries only the pipe casing knob for GT++'s plant.
    const gtpp = {
      ...chemPlant,
      source: { recipeMap: "Chemical Plant" },
      machineConfigControls: [pipeControl()],
    } as unknown as Recipe;
    expect(getRecipeCoilTierControl(gtpp, {})?.current.key).toBe("cupronickel");
    expect(getMachineDurationMultiplier(gtpp, { coilTier: "kanthal" })).toBeCloseTo(1, 10);
    expect(getMachineDurationMultiplier(gtpp, { coilTier: "tpv" })).toBeCloseTo(0.5, 10);

    // GT Not Leisure's plant gets its coil from the same entry on the LCR map.
    const gtnl = {
      machineType: "Chemical Plant",
      source: { recipeMap: "Large Chemical Reactor" },
      machineConfigControls: [],
    } as unknown as Recipe;
    expect(getMachineEutMultiplier(gtnl, { coilTier: "kanthal" })).toBeCloseTo(0.8 * 0.95, 10);
  });

  it("doubles the Multi Smelter's parallels per coil tier (issue #9)", () => {
    // MTEMultiFurnace: mLevel = 4 << (coil ordinal - 1), and the structure
    // needs a coil to form at all, so Cupronickel is the floor at 8. The 2.9
    // tooltip scraped no coil, so the table carries the knob.
    const smelter = { machineType: "Multi Smelter", minimumTier: "LV", eut: 4 } as unknown as Recipe;
    expect(getRecipeCoilTierControl(smelter, {})?.current.key).toBe("cupronickel");
    expect(getMachineStructuralParallels(smelter, { coilTier: "cupronickel" })).toBe(8);
    expect(getMachineStructuralParallels(smelter, { coilTier: "kanthal" })).toBe(16);
    expect(getMachineStructuralParallels(smelter, { coilTier: "eternal" })).toBe(8 * 2 ** 13);
  });

  it("scales voltage-driven parallels off our ULV-based tier ordinal", () => {
    // The reference counts LV as 0, we count it as 1. Zhuhai is
    // ((theirTier + 1) + 1) * 2, which is (ourTier + 1) * 2.
    const zhuhai = getMachineBehaviour("Zhuhai - Fishing Port");
    expect(
      resolveCoefficient(zhuhai?.parallels, { tier: () => 0, value: () => 0, voltageTier: 1 }, 1),
    ).toBe(4);
    expect(
      resolveCoefficient(zhuhai?.parallels, { tier: () => 0, value: () => 0, voltageTier: 8 }, 1),
    ).toBe(18);

    // Density^2 is floor((theirTier + 1) / 2) + 1 = floor(ourTier / 2) + 1.
    const density = getMachineBehaviour("Density^2");
    for (const [ordinal, expected] of [
      [1, 1],
      [2, 2],
      [3, 2],
      [4, 3],
    ]) {
      expect(
        resolveCoefficient(
          density?.parallels,
          { tier: () => 0, value: () => 0, voltageTier: ordinal },
          1,
        ),
      ).toBe(expected);
    }
  });

  it("reproduces the reference's own numbers for every machine it claims", () => {
    // `reference-coefficients.json` is ShadowTheAge's machines.ts evaluated over
    // a grid of voltage tiers and choice indices. Regenerate it by dropping a
    // probe into that repo's src/ that walks `machines`, calls GetParameter for
    // speed/power/parallels and describes the overclocker, then running jest.
    //
    // Their voltageTier counts LV as 0; ours counts ULV as 0, so a sample's
    // voltageTier maps to ours by adding one.
    const reference = referenceCoefficients as Record<string, ReferenceEntry>;
    const problems: string[] = [];
    let checked = 0;

    // Machines we deliberately model differently from the reference, with the
    // reason recorded on their table entry. Most of these were re-verified
    // against the GT5-Unofficial source directly (see the entries' comments);
    // several exist because GTNH rewrote the machine after the reference was
    // written, so the reference tracks a class that is no longer craftable.
    const DIVERGES_FROM_REFERENCE = new Set([
      // Two recipe-map modes; Java charges 15% EU in distillery mode, not
      // the reference's 85%. Source boundaries covered in dangote-distillus.test.ts.
      "Dangote Distillus",
      // Java's 0.9f, ceil ticks and the custom supplier's floored parallels.
      // Covered at recipe-rate boundaries in neutron-activator.test.ts.
      "Neutron Activator",
      // Real hatch combinations and the independent source-voltage OC cap;
      // the reference only asks for raw amps. See hile.test.ts.
      "Hyper-Intensity Laser Engraver",
      // A fixed 20-tick cycle with no energy hatch, so nothing to overclock;
      // the reference overclocks the recipe's duration. See
      // extreme-heat-exchanger.test.ts.
      "Extreme Heat Exchanger",
      "Utupu-Tanuri",
      "Zyngen",
      "Exothermic Hearth",
      "Endothermic Fridge",
      "Cryogenic Freezer",
      "Mega Oil Cracker",
      "Mega Alloy Blast Smelter",
      "Mega Distillation Tower",
      "Large Thermal Refinery",
      "Industrial Wire Factory",
      "Amazon Warehousing Depot",
      "Industrial Mixing Machine",
      "Multiblock Mixer",
      "Industrial Sledgehammer",
      "Industrial Precision Lathe",
      "Industrial Arc Furnace",
      "Industrial Coke Oven",
      "Coke Oven",
      "Hot Isostatic Pressurization Unit",
      "Spinmatron-2737",
      "Source Chamber",
      "Target Chamber",
      // The steam multiblocks were rewritten (single controller, casing-tier
      // pressure, flat 1.6 / tierMachine); the reference still models the old
      // upgrade ladder. Transcribed from MTESteamMacerator and siblings.
      "Steam Grinder",
      "Steam Squasher",
      "Steam Separator",
      "Steam Purifier",
      "Steam Presser",
      "Steam Blender",
      "Steam Fuser",
      "Steam Hearth",
    ]);

    for (const [name, entry] of Object.entries(reference)) {
      const behaviour = getMachineBehaviour(name);
      if (!behaviour || DIVERGES_FROM_REFERENCE.has(name)) {
        continue;
      }

      for (const sample of entry.samples) {
        if (
          typeof sample.speed !== "number" ||
          typeof sample.power !== "number" ||
          typeof sample.parallels !== "number"
        ) {
          continue;
        }

        const ctx = {
          tier: () => sample.choiceValue,
          value: () => sample.choiceValue,
          voltageTier: sample.voltageTier + 1,
        };
        const at = `${name} @tier${sample.voltageTier} choice${sample.choiceValue}`;

        const speed = resolveCoefficient(behaviour.speed, ctx, 1);
        const power = resolveCoefficient(behaviour.power, ctx, 1);
        const parallels = resolveCoefficient(behaviour.parallels, ctx, 1);
        const spec = resolveOverclockSpec(behaviour, ctx);

        if (!close(speed, sample.speed)) problems.push(`${at}: speed ${speed} vs ${sample.speed}`);
        if (!close(parallels, sample.parallels)) {
          problems.push(`${at}: parallels ${parallels} vs ${sample.parallels}`);
        }
        // The heat machines are the one place the two models put a number in
        // different homes: the reference folds the coil heat EU discount into
        // `power`, while we apply it in the heat path in overclock.ts, where
        // the recipe's heat requirement is known. Their `power` is therefore
        // expected to differ, and is checked by the overclock tests instead.
        if (spec !== HEAT_OVERCLOCK && !close(power, sample.power)) {
          problems.push(`${at}: power ${power} vs ${sample.power}`);
        }
        const expected = sample.overclocker;
        if (spec !== HEAT_OVERCLOCK && expected && typeof expected === "object") {
          if (expected.kind === "null") {
            // Their NullOverclocker and our zero-step rule say the same thing.
            if (spec && (spec.maxPerfect !== 0 || spec.maxNormal !== 0)) {
              problems.push(`${at}: expected no overclocks, got ${JSON.stringify(spec)}`);
            }
          } else {
            const maxPerfect = expected.maxPerfect === "inf" ? Infinity : expected.maxPerfect;
            const maxNormal = expected.maxNormal === "inf" ? Infinity : expected.maxNormal;
            if (
              spec?.maxPerfect !== maxPerfect ||
              spec?.maxNormal !== maxNormal ||
              spec?.multiplier !== expected.multiplier
            ) {
              problems.push(
                `${at}: overclock ${JSON.stringify(spec)} vs ${JSON.stringify(expected)}`,
              );
            }
          }
        }
        checked++;
      }
    }

    expect(problems.slice(0, 20)).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });

  it("only claims machines with a recorded provenance", () => {
    const referenceNames = new Set(
      Object.keys(referenceCoefficients as Record<string, unknown>).map(normalizeMachineName),
    );
    // Entries transcribed straight from the GT5-Unofficial source rather than
    // the reference calculator; each one's table comment cites its class.
    const SOURCE_VERIFIED = new Set(
      [
        "Mega Blast Furnace",
        "Arc Furnace",
        "Short Circuit Heater",
        // The plain parallels-per-voltage-tier batch, from
        // gregtech.common.tileentities.machines.multi (MTEIndustrialChemicalBath
        // and siblings); the reference calculator never covered these.
        "Industrial Chemical Bath",
        "Industrial Bending Machine",
        "Industrial 3D Copying Machine",
        "Mass Solidifier",
        "L.A.T.E.X.",
        // The steam multiblocks, from MTESteamMacerator and its siblings in
        // gregtech.common.tileentities.machines.multi.steam.
        "Steam Grinder",
        "Steam Squasher",
        "Steam Separator",
        "Steam Purifier",
        "Steam Presser",
        "Steam Blender",
        "Steam Fuser",
        "Steam Hearth",
        // GT++'s Electric Auto Workbench, from MTEElectricAutoWorkbench in
        // gtPlusPlus.xmod.gregtech.common.tileentities.automation; not a
        // recipe-map machine, so the reference never covered it.
        "Auto Workbench",
        // Railcraft's TileBlastFurnace, whose GTNH Advanced Coke Oven recipes
        // and fuel list come from RailcraftCraftingManager.blastFurnace.
        "Advanced Coke Oven",
        // MTEPreciseAssembler's dedicated precise mode has no speed/parallels bonus.
        "Precise Assembler",
        // kubatech's MTEExtremeEntityCrusher and MobHandlerLoader; the
        // reference never modelled it. extreme-entity-crusher.test.ts.
        "Extreme Entity Crusher",
        // Twist Space Technology 0.8.0 (the "tst" addon set), from the mod's own
        // classes and Config.java defaults; the reference never covered addons.
        "Holy Separator",
        "Intensify Chemical Distorter",
        "Magnetic Domain Constructor",
        "Magnetic Drive Pressure Former",
        '"Mini" Magnetic Mixer',
        "Miracle Top",
        "Molecule Deconstructor",
        "Physical Form Switcher",
        "Precise High-Energy Photonic Quantum Master",
        "Silksong",
        "Space Scaler",
        "Crystalline Infinitier",
        "ElvenWorkshop",
        "Industrial Magnetar Separator",
        "Integrated Assembly Matrix",
        "Large Canner",
        "Large Industrial Coking Factory",
        "Manufacturing Center",
        '"Mini" Household Cell Fragmentizer',
        "Mega Solar Panel Factory",
        "Micro SpaceTime Fabricatorio",
        "Scavenger",
        "Thermal Energy Devourer",
        "Vacuum Filter Extractor",
        "Mass Fabricator : Genesis",
        "Advanced Mega Oil Cracker",
        "Advanced Circuit Assembly Line",
        "Core Device of Human Power Generation Facility",
        "Giant Vacuum Drying Furnace",
        "HyperSpacetimeTransformer",
        "Hyper Thermal Convector",
        "PULSAR - Incompact Cyclotron",
        "Indistinct Tentacle",
        // GT Not Leisure's steam multiblocks (the "gtnl" and "tst-gtnl" addon
        // sets), from SteamMultiMachineBase and its subclasses; see gtnl-steam.ts.
        "Large Steam Bender",
        "Large Steam Centrifuge",
        "Large Steam Chemical Bath",
        "Large Steam Circuit Assembler",
        "Large Steam Compressor",
        "Large Steam Crusher",
        "Large Steam Cutting",
        "Large Steam Extractor",
        "Large Steam Extruder",
        "Large Steam Forming Press",
        "Large Steam Forging Hammer",
        "Large Steam Lathe",
        "Large Steam Ore Washer",
        "Large Steam Sifter",
        "Large Steam Thermal Centrifuge",
        "Large Steam Wiremill",
        "Large Steam Mixer",
        "Large Steam Furnace",
        "Steam Supercompressor",
        "Steam Manufacturer",
        "Steam Woodcutter",
        "Steam Carpenter",
        "Perfect Steam Progenitor",
        "Steam Stone Superheater",
        "Steam Extractinator",
        "Steam Cracker",
        "Steam Rock Breaker",
        "Updraft Kiln",
        "Infernal Coke Oven",
        "Hyper Pressure Reactor",
        "Compact Hyper Pressure Reactor",
        "Primitive Distillation Tower",
        // GTNL's ElectricBlastFurnace (structuralReconstructionPlan).
        "Electric Industrial Blast Furnace",
        // GTNL's coil machines, on WirelessEnergyMultiMachineBase or GTMMultiMachineBase.
        "Chemical Complex",
        "Crystal Builder",
        "Dissolution Core",
        "Extreme Electric Furnace",
        "Gemini Containment System",
        "Giant Electrochemical Workstation",
        "Heavy Rolling",
        "Mega Brewer",
        "Mega Wiremill",
        "Molten Core",
        "Magnetic Energy Reaction Furnace",
        "Phase Change Cube",
        "Mega Vacuum Drying Furnace",
        "Cracker Hub",
        "Large Alloy Smelter",
        "Large Pyrolysis Oven",
        "Fuel Refining Complex",
        "Atomic Energy Excitation Plant",
        "Vacuum Drying Furnace",
        "Mega Industrial Blast Furnace",
        "Blaze Blast Furnace",
        "Industrial Alloy Blast Smelter",
        // TST_SwelegfyrBlastFurnace, with its Config.java defaults.
        "Swelegfyr Blast Furnace",
      ].map(normalizeMachineName),
    );
    // Every entry must trace back to a reference definition or a direct source
    // transcription, under its own name or an alias - nothing is invented.
    const untraceable = machineTableNames().filter((name) => {
      const behaviour = getMachineBehaviour(name);
      const candidates = [name, ...(behaviour?.aliases ?? [])].map(normalizeMachineName);
      return !candidates.some(
        (candidate) => referenceNames.has(candidate) || SOURCE_VERIFIED.has(candidate),
      );
    });

    expect(untraceable).toEqual([]);
  });

  it("runs the steam multiblocks at 62.5% basic and 125% high pressure", () => {
    // MTESteamMacerator and siblings: duration x 1.6 / tierMachine, 8 fixed
    // parallels, no overclocking. The macerator's 300-tick recipe runs in 480
    // ticks on a bronze build and 240 on high pressure.
    // eut 0, as every steam recipe reads by the time effects run: the handler
    // zeroes EU (they burn steam), which is also what frees all 8 parallels
    // from the powered-parallel cap.
    const grinder = {
      machineType: "Steam Grinder",
      minimumTier: "ULV",
      eut: 0,
      machineConfigControls: [],
    } as unknown as Recipe;
    const bronze = { machineConfigTiers: {} };
    const highPressure = { machineConfigTiers: { steamPressure: "high" } };

    expect(getMachineDurationMultiplier(grinder, bronze)).toBeCloseTo(1.6, 10);
    expect(getMachineDurationMultiplier(grinder, highPressure)).toBeCloseTo(0.8, 10);
    expect(getMachineParallelMultiplier(grinder, bronze)).toBe(8);
    const spec = resolveOverclockSpec(getMachineBehaviour("Steam Grinder"), {
      tier: () => 0,
      value: () => 0,
      voltageTier: 1,
    });
    expect(spec).toEqual(OVERCLOCK.none());

    // The Steam Hearth's map is vanilla smelting: the machine runs GT's fixed
    // 128-tick furnace recipe while the dataset's base is the 200-tick vanilla
    // smelt, so its multiplier lands the shown duration on the game's own 204
    // ticks basic and 102 high pressure.
    const hearth = { ...grinder, machineType: "Steam Hearth" } as Recipe;
    expect(200 * getMachineDurationMultiplier(hearth, bronze)).toBeCloseTo(204.8, 10);
    expect(200 * getMachineDurationMultiplier(hearth, highPressure)).toBeCloseTo(102.4, 10);
  });

  it("gives the Naquadah Fuel Refinery field restriction coils, not heating coils", () => {
    // MTENaquadahFuelRefinery: 4 parallels per coil tier, one perfect
    // overclock per coil tier above the recipe's minimum (its special value),
    // no voltage overclocking. The dataset scraped the tooltip's "Coil Tier"
    // as the heating coil ladder; that knob must be replaced, not shown.
    const nfr = {
      machineType: "Naquadah Fuel Refinery",
      minimumTier: "UHV",
      eut: 0,
      nei: { additionalInfo: ["Special value: 2"] },
      machineConfigControls: [coilControl()],
    } as unknown as Recipe;

    // The scraped heating coil is hidden and the real coils take its place,
    // offered from the recipe's own minimum tier upward.
    const controls = getRecipeMachineConfigTierControls(nfr, { machineConfigTiers: {} });
    expect(controls.map((control) => control.id)).toEqual(["fieldRestrictionCoil"]);
    expect(getRecipeCoilTierControl(nfr, {})).toBeUndefined();
    expect(controls[0].tiers.map((tier) => tier.key)).toEqual(["t2", "t3", "t4"]);
    expect(controls[0].current.key).toBe("t2");

    // Parallels count the coil's position on the FULL ladder even though the
    // recipe's minimum hides the rungs below it: T2 default is 8, T4 is 16.
    expect(getMachineParallelMultiplier(nfr, { machineConfigTiers: {} })).toBe(8);
    expect(
      getMachineParallelMultiplier(nfr, { machineConfigTiers: { fieldRestrictionCoil: "t4" } }),
    ).toBe(16);

    // T4 coils on a T2-minimum recipe are two perfect overclocks; at the
    // minimum there are none, and extra voltage alone buys nothing.
    const behaviour = getMachineBehaviour("Naquadah Fuel Refinery");
    expect(
      resolveOverclockSpec(
        behaviour,
        buildMachineContext(nfr, { machineConfigTiers: { fieldRestrictionCoil: "t4" } }),
      ),
    ).toEqual(OVERCLOCK.perfect(2));
    expect(
      resolveOverclockSpec(behaviour, buildMachineContext(nfr, { machineConfigTiers: {} })),
    ).toEqual(OVERCLOCK.perfect(0));
  });

  it("leaves machines it does not cover on the dataset's own values", () => {
    expect(getMachineBehaviour("Some Machine We Have Not Verified")).toBeUndefined();

    const unlisted = { ...chemPlant, machineType: "Some Machine We Have Not Verified" } as Recipe;
    const node = {
      overclockTier: "IV",
      coilTier: "tpv",
      machineConfigTiers: { pipeCasing: "titanium" },
    };

    // Falls back to the scraped 99s rather than silently reading as 1.
    expect(getMachineDurationMultiplier(unlisted, node)).toBe(99);
    expect(getMachineParallelMultiplier(unlisted, node)).toBe(17);
  });
});

describe("pipe casings", () => {
  // The dataset's scraped knob: the fluid pipe ladder with two rungs no
  // machine takes, handed to every machine whose tooltip says "Pipe Casing".
  const SCRAPED_KEYS = ["bronze", "steel", "titanium", "tungstensteel", "ptfe", "pbi"];
  function scrapedPipeControl(): MachineConfigControl {
    return {
      id: "pipeCasing",
      label: "Pipe Casing",
      minimumKey: "bronze",
      defaultKey: "bronze",
      tiers: SCRAPED_KEYS.map((key) => ({
        key,
        label: key,
        parallelMultiplier: 99,
        resource: resource(),
      })),
    };
  }
  const recipeFor = (machineType: string) =>
    ({
      machineType,
      minimumTier: "LV",
      eut: 16,
      machineConfigControls: [scrapedPipeControl()],
    }) as unknown as Recipe;
  const controlIds = (recipe: Recipe, tiers: Record<string, string> = {}) =>
    getRecipeMachineConfigTierControls(recipe, { machineConfigTiers: tiers }).map(
      (control) => control.id,
    );

  it("gives the lathe item pipe casings, tin to black plutonium (MTEMultiLathe)", () => {
    const lathe = recipeFor("Industrial Precision Lathe");
    const [control, ...rest] = getRecipeMachineConfigTierControls(lathe, {});

    expect(rest).toEqual([]);
    expect(control.id).toBe("itemPipeCasing");
    expect(control.tiers.map((tier) => tier.label)).toEqual([
      "Tin",
      "Brass",
      "Electrum",
      "Platinum",
      "Osmium",
      "Quantium",
      "Fluxed Electrum",
      "Black Plutonium",
    ]);
    expect(control.tiers[0].resource.id).toBe("gregtech:gt.blockcasings11");
    expect(control.tiers[7].resource.id).toBe("gregtech:gt.blockcasings11@7");
    expect(control.tiers[7].resource.displayName).toBe("Black Plutonium Item Pipe Casing");

    // getMaxParallelRecipes: pipeTier * 8, tin = 1.
    const parallels = (key: string) =>
      getMachineStructuralParallels(lathe, { machineConfigTiers: { itemPipeCasing: key } });
    expect(parallels("tin")).toBe(8);
    expect(parallels("black-plutonium")).toBe(64);
  });

  it("carries a lathe saved on the old knob to the item pipe with the same parallels", () => {
    const lathe = recipeFor("Industrial Precision Lathe");
    SCRAPED_KEYS.forEach((key, position) => {
      const node = { machineConfigTiers: { pipeCasing: key } };
      expect(getMachineStructuralParallels(lathe, node)).toBe((position + 1) * 8);
    });
    expect(
      getRecipeMachineConfigTierControls(lathe, { machineConfigTiers: { pipeCasing: "pbi" } })[0]
        .current.key,
    ).toBe("quantium");

    // A pick made on the real knob wins over whatever the old one says.
    expect(
      getMachineStructuralParallels(lathe, {
        machineConfigTiers: { pipeCasing: "pbi", itemPipeCasing: "tin" },
      }),
    ).toBe(8);
  });

  it("never offers PTFE or PBI pipe casings, which no structure accepts", () => {
    for (const machine of ["Chemical Plant", "Industrial Autoclave"]) {
      const control = getRecipeMachineConfigTierControls(recipeFor(machine), {}).find(
        (entry) => entry.id === "pipeCasing",
      );
      expect(control?.tiers.map((tier) => tier.key)).toEqual([
        "bronze",
        "steel",
        "titanium",
        "tungstensteel",
      ]);
      expect(control?.tiers[3].resource.id).toBe("gregtech:gt.blockcasings2@15");
    }

    // A plan saved on either keeps the best real casing, tungstensteel.
    const chemPlantRecipe = recipeFor("Chemical Plant");
    for (const key of ["ptfe", "pbi"]) {
      expect(
        getMachineStructuralParallels(chemPlantRecipe, { machineConfigTiers: { pipeCasing: key } }),
      ).toBe(8);
      expect(
        getMachineEutMultiplier(recipeFor("Industrial Autoclave"), {
          machineConfigTiers: { pipeCasing: key },
        }),
      ).toBeCloseTo(8 / 12, 10);
    }
  });

  it("hides the scraped pipe knob on machines that have no fluid pipes", () => {
    for (const machine of [
      "Dissection Apparatus",
      "Industrial Wire Factory",
      "Amazon Warehousing Depot",
      "Industrial Mixing Machine",
    ]) {
      expect(controlIds(recipeFor(machine))).toEqual(["itemPipeCasing"]);
    }
    expect(controlIds(recipeFor("Steam Blender"))).toEqual(["steamPressure"]);
    expect(controlIds(recipeFor("Industrial Autoclave"))).toEqual([
      "pipeCasing",
      "itemPipeCasing",
    ]);
  });

  it("keeps Railcraft's Advanced Coke Oven at one unoverclocked operation", () => {
    const behaviour = getMachineBehaviour("Advanced Coke Oven");
    const ctx = { tier: () => 0, value: () => 0, voltageTier: 4 };
    expect(resolveOverclockSpec(behaviour, ctx)).toEqual(OVERCLOCK.none());
    expect(resolveCoefficient(behaviour?.parallels, ctx, 1)).toBe(1);

    const recipe = {
      machineType: "Advanced Coke Oven",
      minimumTier: "MV",
      durationTicks: 20,
      eut: 0,
      machineHandlers: [
        {
          id: "advanced-coke-oven",
          label: "Advanced Coke Oven",
          machineType: "Advanced Coke Oven",
          minimumTier: "MV",
          kind: "multiblock",
        },
      ],
    } as unknown as Recipe;
    const stats = getOverclockedRecipeStats(recipe, {
      overclockTier: "EV",
      coilTier: undefined,
      machineHandlerId: "advanced-coke-oven",
      machineConfigTiers: {},
    });
    expect(stats).toMatchObject({ durationTicks: 20, eut: 0, overclockSteps: 0 });
    expect(getMachineParallelMultiplier(recipe, {})).toBe(1);
  });
});

describe("Twist Space Technology machines", () => {
  // Transcribed from TST 0.8.0's source with its shipped Config.java defaults; see the
  // section comment in machine-table.ts. Each pin names the Java it reproduces.
  const at = (overrides: Partial<Parameters<typeof resolveCoefficient>[1]> & { values?: Record<string, number> }) => ({
    tier: (id: string) => overrides.values?.[id] ?? 0,
    value: (id: string) => overrides.values?.[id] ?? 0,
    voltageTier: 5,
    ...overrides,
  });
  const speed = (name: string, ctx: ReturnType<typeof at>) => resolveCoefficient(getMachineBehaviour(name)?.speed, ctx, 1);
  const power = (name: string, ctx: ReturnType<typeof at>) => resolveCoefficient(getMachineBehaviour(name)?.power, ctx, 1);
  const parallels = (name: string, ctx: ReturnType<typeof at>) =>
    resolveCoefficient(getMachineBehaviour(name)?.parallels, ctx, 1);
  const overclock = (name: string, ctx: ReturnType<typeof at>) => resolveOverclockSpec(getMachineBehaviour(name)!, ctx);

  it("no name or alias is claimed by two entries", () => {
    expect(machineTableNameCollisions()).toEqual([]);
  });

  it("reads the hatches' total power the way TST rounds it", () => {
    // GTUtility.getTierExtended rounds up; TSTUtils.calculateVoltageTier, cast to int, rounds down.
    expect(tstPowerTierCovering(32)).toBe(1); // one LV amp
    expect(tstPowerTierCovering(64)).toBe(2); // a 2 A LV hatch reads as MV
    expect(tstPowerTierWithin(64)).toBe(1);
    expect(tstPowerTierCovering(4 * 8192)).toBe(6); // 4 A IV covers LuV exactly
    expect(tstPowerTierWithin(4 * 8192)).toBe(6);
  });

  it("Holy Separator: 0.9^T duration, 8 parallels a piece, perfect from 16 pieces", () => {
    const ctx = at({ totalPowerEuT: 524288, values: { holySeparatorPieces: 16 } }); // 1 A UV: T = 8
    expect(speed("Holy Separator", ctx)).toBeCloseTo(1 / 0.9 ** 8, 9);
    expect(parallels("Holy Separator", ctx)).toBe(128);
    expect(overclock("Holy Separator", ctx)).toEqual(OVERCLOCK.perfect());
    expect(overclock("Holy Separator", at({ values: { holySeparatorPieces: 8 } }))).toEqual(OVERCLOCK.normal());
  });

  it("Magnetic Drive Pressure Former: 8x extruding, 16x otherwise, times 1 + coil tier", () => {
    const extruder = at({ recipeMap: "Extruder", values: { heatingCoil: 3 } });
    expect(speed("Magnetic Drive Pressure Former", extruder)).toBe(32);
    expect(power("Magnetic Drive Pressure Former", extruder)).toBe(0.75);
    expect(overclock("Magnetic Drive Pressure Former", extruder)).toEqual(OVERCLOCK.normal());
    expect(overclock("Magnetic Drive Pressure Former", at({ recipeMap: "Extruder", values: { heatingCoil: 11 } })))
      .toEqual(OVERCLOCK.perfect());
    expect(speed("Magnetic Drive Pressure Former", at({ recipeMap: "Bending Machine", values: { heatingCoil: 3 } }))).toBe(64);
  });

  it("Intensify Chemical Distorter: LCR mode 10x and 1024 parallels; a coil-heat gate", () => {
    expect(speed("Intensify Chemical Distorter", at({ recipeMap: "Large Chemical Reactor" }))).toBe(10);
    expect(parallels("Intensify Chemical Distorter", at({ recipeMap: "Intense Chemical Distorter" }))).toBe(16);
    const gate = getMachineBehaviour("Intense Chemical Distorter")!.recipeGate!;
    expect(gate(at({ recipeSpecialValue: 5000, values: { heatingCoil: 3 } }))).toMatch(/5000 K/); // TPV 4501 K
    expect(gate(at({ recipeSpecialValue: 4501, values: { heatingCoil: 3 } }))).toBeUndefined();
  });

  it("Precise Photonic Quantum Master: 10000 / (10000 + increments), halved engraving", () => {
    // 25 UV casings (index 8): 25 x 4000 = 100000 increment.
    const engraving = at({ recipeMap: "Laser Engraver", values: { photonUpgradeCasings: 8 } });
    expect(speed("Precise High-Energy Photonic Quantum Master", engraving)).toBeCloseTo(22, 9);
    expect(overclock("Precise High-Energy Photonic Quantum Master", engraving)).toEqual(OVERCLOCK.normal());
    expect(overclock("Precise High-Energy Photonic Quantum Master", at({ values: { photonUpgradeCasings: 12 } })))
      .toEqual(OVERCLOCK.perfect()); // UMV
  });

  it("Thermal Energy Devourer and Vacuum Filter Extractor round the same power differently", () => {
    const twoAmpLv = { totalPowerEuT: 64 };
    expect(speed("Thermal Energy Devourer", at({ ...twoAmpLv, values: { thermalDevourerMode: 0 } }))).toBe(4); // 0.5 / 2
    expect(power("Thermal Energy Devourer", at({ ...twoAmpLv, values: { thermalDevourerMode: 1 } }))).toBe(0.5);
    expect(speed("Vacuum Filter Extractor", at(twoAmpLv))).toBe(3); // 1 / (1 + 2)
    expect(overclock("Vacuum Filter Extractor", at({ recipeMap: "Distillery" }))).toEqual(OVERCLOCK.perfect());
  });

  it("Manufacturing Center: core tier sets speed, EU and the highest recipe tier", () => {
    const uv = at({ values: { manufacturingCenterCore: 3 }, voltageTier: 8, recipeVoltageTier: 9 });
    expect(speed("Manufacturing Center", uv)).toBeCloseTo(2.7, 9);
    expect(power("Manufacturing Center", uv)).toBeCloseTo(0.55, 9);
    expect(parallels("Manufacturing Center", uv)).toBe(16);
    expect(getMachineBehaviour("Manufacturing Center")!.recipeGate!(uv)).toMatch(/core/);
  });

  it("Giant Vacuum Drying Furnace and the Hyper Spacetime Transformer's matrix gate", () => {
    // 0.8^T / (0.5 x (coil + 1)) as duration: Eternal coils (14) at T = 9.
    const furnace = at({ totalPowerEuT: 524288 * 4, values: { heatingCoil: 13, dryingFurnacePieces: 2 } });
    expect(speed("Giant Vacuum Drying Furnace", furnace)).toBeCloseTo(7 / 0.8 ** 9, 9);
    expect(parallels("Giant Vacuum Drying Furnace", furnace)).toBe(32 * 2 * 14);
    // Matrix tier 2 allows recipes up to UEV (V[10]); a UIV recipe (tier 11) is refused.
    const gate = getMachineBehaviour("Hyper Spacetime Transformer")!.recipeGate!;
    expect(gate(at({ recipeVoltageTier: 10, values: { spacetimeEnergyMatrix: 2 } }))).toBeUndefined();
    expect(gate(at({ recipeVoltageTier: 11, values: { spacetimeEnergyMatrix: 2 } }))).toMatch(/Matrix/);
  });

  it("Indistinct Tentacle: speed by map, perfect below the casing tier, two recipe gates", () => {
    const zpmCasing = { tentacleComponentCasing: 6 }; // meta 6 = ZPM casing
    expect(speed("Indistinct Tentacle", at({ recipeMap: "Assembler", values: zpmCasing }))).toBe(4);
    expect(speed("Indistinct Tentacle", at({ recipeMap: "Component Assembly Line", values: zpmCasing }))).toBe(2);
    expect(overclock("Indistinct Tentacle", at({ recipeVoltageTier: 6, values: zpmCasing }))).toEqual(OVERCLOCK.perfect());
    expect(overclock("Indistinct Tentacle", at({ recipeVoltageTier: 7, values: zpmCasing }))).toEqual(OVERCLOCK.normal());
    const gate = getMachineBehaviour("Indistinct Tentacle")!.recipeGate!;
    expect(gate(at({ recipeVoltageTier: 8, values: zpmCasing }))).toBeUndefined();
    expect(gate(at({ recipeVoltageTier: 9, values: zpmCasing }))).toMatch(/casing/);
  });

  it("single-machine TST maps reach their machine by the map's name", () => {
    for (const [map, machine] of [
      ["Coking Factory Recipes", "Large Industrial Coking Factory"],
      ["Intense Chemical Distorter", "Intensify Chemical Distorter"],
      ["Micro SpaceTime Fabricatorio Recipes", "Micro SpaceTime Fabricatorio"],
      ["Mass Fabricator: Genesis", "Mass Fabricator : Genesis"],
      ["Quantum Inversion", "Miracle Top"],
    ] as const) {
      expect(getMachineBehaviour(map)).toBe(getMachineBehaviour(machine));
    }
    // The fake cutting saw map shares GT's "Cutting Machine" name: never the Holy Separator.
    expect(getMachineBehaviour("Cutting Machine")).not.toBe(getMachineBehaviour("Holy Separator"));
  });
});

/**
 * GT and GT++ machines whose 2.9 tooltips gave the pipeline no knob, so the
 * table carries it (issues #7 and #9). Every number here is read off the
 * pinned client jar, gregtech-5.09.54.265.jar, not off a tooltip or the wiki.
 */
describe("coils the dataset never scraped", () => {
  const at = (overrides: Partial<Parameters<typeof resolveCoefficient>[1]> & { values?: Record<string, number> }) => ({
    tier: (id: string) => overrides.values?.[id] ?? 0,
    value: (id: string) => overrides.values?.[id] ?? 0,
    voltageTier: 5,
    ...overrides,
  });

  /** The one knob the 2.9 tooltip did scrape for the Large Fluid Extractor. */
  function solenoidControl(): MachineConfigControl {
    return {
      id: "solenoidCoil",
      label: "Solenoid",
      minimumKey: "mv",
      tiers: [
        { key: "mv", label: "MV", parallelMultiplier: 16, resource: resource() },
        { key: "hv", label: "HV", parallelMultiplier: 24, resource: resource() },
      ],
    };
  }

  const fluidExtractor = {
    machineType: "Large Fluid Extractor",
    minimumTier: "EV",
    eut: 120,
    machineConfigControls: [solenoidControl()],
  } as unknown as Recipe;

  it("gives the Large Fluid Extractor its heating coil knob (issue #7)", () => {
    expect(getRecipeCoilTierControl(fluidExtractor, {})?.current.key).toBe("cupronickel");

    // MTELargeFluidExtractor: getSpeedBonus() is 1 / (1.5 + 0.1 x coil tier)
    // and getEUMultiplier() is 0.8 x 0.9^coil tier, where the coil tier is
    // HeatingCoilLevel.getTier() - which is our control's index, since
    // getTier() is ordinal - 2 and Cupronickel sits at ordinal 2.
    expect(getMachineDurationMultiplier(fluidExtractor, { coilTier: "cupronickel" })).toBeCloseTo(1 / 1.5, 10);
    expect(getMachineDurationMultiplier(fluidExtractor, { coilTier: "kanthal" })).toBeCloseTo(1 / 1.6, 10);
    expect(getMachineEutMultiplier(fluidExtractor, { coilTier: "kanthal" })).toBeCloseTo(0.8 * 0.9, 10);

    // The solenoid knob the dataset did scrape stays: getMaxParallelRecipes()
    // is 8 x the solenoid's voltage tier, which the scraped control carries.
    expect(getRecipeMachineConfigTierControls(fluidExtractor, {}).map((control) => control.id))
      .toContain("solenoidCoil");
  });

  it("gates the Large Fluid Extractor's energy hatches on its glass", () => {
    // MTELargeFluidExtractor.checkMachine refuses an energy hatch above the
    // glass, and chainAllGlasses runs HV (GlassTier 3) up to UXV (13).
    expect(getRecipeMachineConfigTierControls(fluidExtractor, {}).map((control) => control.id))
      .toContain("glassTier");

    const gate = getMachineBehaviour("Large Fluid Extractor")!.recipeGate!;
    // An EV hatch (4) inside IV glass (index 1 = tier 4) builds; an IV hatch
    // (5) in the same glass does not.
    expect(gate(at({ hatchTier: 4, values: { glassTier: 1 } }))).toBeUndefined();
    expect(gate(at({ hatchTier: 5, values: { glassTier: 1 } }))).toMatch(/glass/i);
  });

  /**
   * The multiblock thermal centrifuge's 2.9 tooltip scraped neither of the
   * component ladders its structure asks for, so the card had no knob for
   * either and every formula read rung zero (issue #11).
   */
  const refinery = {
    machineType: "Large Thermal Refinery",
    minimumTier: "EV",
    eut: 120,
  } as unknown as Recipe;

  it("gives the Large Thermal Refinery its solenoid and coil knobs (issue #11)", () => {
    expect(getRecipeMachineConfigTierControls(refinery, {}).map((control) => control.id))
      .toContain("solenoidCoil");
    expect(getRecipeCoilTierControl(refinery, {})?.current.key).toBe("cupronickel");

    // The knob's rungs are the game's own: gt.blockcasings.cyclotron_coils
    // metas 0-10, MV to UMV, so a plan saved on the Large Fluid Extractor's
    // scraped solenoid knob means the same rung here.
    const solenoid = getRecipeMachineConfigTierControls(refinery, {}).find(
      (control) => control.id === "solenoidCoil",
    )!;
    expect(solenoid.tiers.map((tier) => tier.key)).toEqual([
      "mv", "hv", "ev", "iv", "luv", "zpm", "uv", "uhv", "uev", "uiv", "umv",
    ]);
    expect(solenoid.current.resource.id).toBe("gregtech:gt.blockcasings.cyclotron_coils");

    // MTEIndustrialThermalCentrifuge.getMaxParallelRecipes: 8 per machine
    // voltage tier plus 2 per solenoid voltage tier (MV solenoid = 2).
    const parallels = (solenoidTier: number) =>
      resolveCoefficient(
        getMachineBehaviour("Large Thermal Refinery")!.parallels,
        at({ values: { solenoidCoil: solenoidTier } }),
        1,
      );
    expect(parallels(0)).toBe(5 * 8 + 2 * 2);
    expect(parallels(2)).toBe(5 * 8 + 4 * 2);

    // And the coil the same entry prices speed and EU on: 1/(2.5 + 0.05 x
    // coil tier) duration, 0.8 x 0.95^coil tier EU, coil tier from Cupronickel.
    expect(getMachineDurationMultiplier(refinery, { coilTier: "cupronickel" })).toBeCloseTo(
      1 / 2.5,
      10,
    );
    expect(getMachineDurationMultiplier(refinery, { coilTier: "kanthal" })).toBeCloseTo(
      1 / 2.55,
      10,
    );
    expect(getMachineEutMultiplier(refinery, { coilTier: "kanthal" })).toBeCloseTo(0.8 * 0.95, 10);

    // Selecting a rung on the card moves the parallels for real.
    expect(
      getMachineStructuralParallels(refinery, {
        overclockTier: "IV",
        machineConfigTiers: { solenoidCoil: "ev" },
      }),
    ).toBe(
      getMachineStructuralParallels(refinery, { overclockTier: "IV" }) + 2 * 2,
    );
  });
});
