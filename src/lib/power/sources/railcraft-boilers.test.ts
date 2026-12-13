import { describe, expect, it } from "vitest";
import { getPowerSource } from "../registry";
import { searchPowerSources } from "../power-search";
import { buildPowerSettingsReader, type PowerSetting } from "../types";

/**
 * The Railcraft boilers against the pack's Railcraft-9.17.36.jar: the
 * patterns in TileBoiler, the cycle math in SteamBoiler and the fuel values
 * the pack registers with FuelManager.
 */
function compute(sourceId: string, settings: Record<string, string> = {}) {
  const source = getPowerSource(sourceId);
  if (!source) {
    throw new Error(`No power source ${sourceId}`);
  }
  return source.compute(buildPowerSettingsReader(source, settings));
}

function setting(sourceId: string, settingId: string): PowerSetting | undefined {
  return getPowerSource(sourceId)?.settings.find((entry) => entry.id === settingId);
}

function optionKeys(sourceId: string, settingId: string): string[] {
  const found = setting(sourceId, settingId);
  return found?.type === "select" ? found.options.map((option) => option.key) : [];
}

function flow(model: ReturnType<typeof compute>, name: string): number | undefined {
  return [...model.inputs, ...model.outputs].find((line) => line.name === name)?.perSecond;
}

function statValue(model: ReturnType<typeof compute>, label: string): string | undefined {
  return model.stats.find((line) => line.label === label)?.value;
}

describe("Railcraft boiler builds (TileBoiler.buildMap patterns)", () => {
  it("offers exactly the six stacks the mod builds, by tank count", () => {
    expect(optionKeys("railcraft-solid-boiler", "build")).toEqual(["1", "8", "12", "18", "27", "36"]);
    expect(optionKeys("railcraft-liquid-boiler", "build")).toEqual(["1", "8", "12", "18", "27", "36"]);
  });

  it("defaults to the one-tank stack on low pressure tanks", () => {
    expect(setting("railcraft-solid-boiler", "build")).toMatchObject({ defaultKey: "1" });
    expect(setting("railcraft-solid-boiler", "pressure")).toMatchObject({ defaultKey: "low" });
  });

  it("makes 10 L/t of steam per low pressure tank and 40 per high pressure tank", () => {
    // convertSteam: tanks x heat/500 litres of water a cycle, x160 in steam,
    // on a 16-tick low pressure cycle and an 8-tick high pressure one.
    expect(flow(compute("railcraft-solid-boiler", { build: "1" }), "Steam")).toBe(200);
    expect(flow(compute("railcraft-solid-boiler", { build: "36" }), "Steam")).toBe(7_200);
    expect(flow(compute("railcraft-solid-boiler", { build: "1", pressure: "high" }), "Steam")).toBe(800);
    expect(flow(compute("railcraft-solid-boiler", { build: "36", pressure: "high" }), "Steam")).toBe(28_800);
  });

  it("takes one litre of water per 160 litres of steam", () => {
    expect(flow(compute("railcraft-solid-boiler", { build: "36", pressure: "high" }), "Water")).toBe(180);
    expect(flow(compute("railcraft-liquid-boiler", { build: "12" }), "Water")).toBe(15);
  });

  it("takes plain water only: Railcraft's canFill refuses anything but water", () => {
    expect(setting("railcraft-solid-boiler", "waterKind")).toBeUndefined();
  });
});

describe("Railcraft boiler fuel (SteamBoiler.getFuelPerCycle, FuelPlugin, FuelManager)", () => {
  it("burns getFuelPerCycle every cycle: 13.4 heat/s on a one-tank low pressure stack", () => {
    // (8 - 0.1 + 0.8 + 2) x 1 per 16 ticks; a coal is worth its 1,600-tick
    // furnace burn, so 13.375 / 1600 items a second.
    const model = compute("railcraft-solid-boiler", { build: "1", fuel: "Coal" });
    expect(flow(model, "Coal")).toBeCloseTo(13.375 / 1_600, 10);
    expect(statValue(model, "Fuel per hour")).toBe("30.09");
  });

  it("burns 828 heat/s on 36 high pressure tanks: a coal every 1.93 seconds", () => {
    // (8 - 3.6 + 0.8 + 4) x 36 per 8 ticks.
    const model = compute("railcraft-solid-boiler", { build: "36", pressure: "high", fuel: "Coal" });
    expect(flow(model, "Coal")).toBeCloseTo(0.5175, 10);
    expect(statValue(model, "One item burns")).toBeUndefined();
  });

  it("prices a liquid fuel by the heat its bucket registers", () => {
    // Creosote registers 6,400 heat per bucket (ModuleCore.addLiquidFuels).
    const creosote = compute("railcraft-liquid-boiler", { build: "1", fuel: "Creosote Oil" });
    expect(flow(creosote, "Creosote Oil")).toBeCloseTo((13.375 / 6_400) * 1_000, 8);
    // EnderIO's IMC registration: 60 RF/cycle / 10 x 6,000 ticks.
    const hootch = compute("railcraft-liquid-boiler", { build: "1", fuel: "Hootch" });
    expect(flow(hootch, "Hootch")).toBeCloseTo((13.375 / 36_000) * 1_000, 8);
  });

  it("lists the fuels the pack registers, and no lava", () => {
    expect(optionKeys("railcraft-liquid-boiler", "fuel")).toEqual([
      "Creosote Oil",
      "Ethanol",
      "Biofuel",
      "Bio Diesel",
      "Hootch",
      "Fuel",
      "Blazing Pyrotheum",
      "Rocket Fuel",
      "Fire Water",
    ]);
    expect(optionKeys("railcraft-solid-boiler", "fuel")).toContain("Coal Coke");
    expect(optionKeys("railcraft-solid-boiler", "fuel")).toContain("Block of Coal");
  });

  it("warns that the liquid firebox takes no lava", () => {
    expect(compute("railcraft-liquid-boiler").warnings?.[0]).toBe(
      "Takes no lava: only the fuels on this list burn in it.",
    );
  });
});

describe("Railcraft boiler warm-up (SteamBoiler.increaseHeat)", () => {
  it("reaches 500 C on one tank in 3m46s of burning", () => {
    expect(statValue(compute("railcraft-solid-boiler", { build: "1" }), "Warm-up")).toBe("3m 46s");
  });

  it("takes 4h34m to reach 1,000 C on 36 tanks", () => {
    expect(
      statValue(compute("railcraft-solid-boiler", { build: "36", pressure: "high" }), "Warm-up"),
    ).toBe("4h 34m");
  });

  it("warns that a dry high pressure boiler explodes on water", () => {
    const high = compute("railcraft-solid-boiler", { pressure: "high" });
    expect(high.warnings?.some((line) => line.includes("explode"))).toBe(true);
    expect(
      compute("railcraft-solid-boiler", { pressure: "low" }).warnings?.some((line) =>
        line.includes("explode"),
      ),
    ).toBe(false);
  });
});

describe("Railcraft boiler cards", () => {
  it("make steam and no EU", () => {
    const model = compute("railcraft-liquid-boiler", { build: "8", pressure: "high" });
    expect(model.euPerTick).toBe(0);
    expect(model.outputs).toEqual([{ name: "Steam", perSecond: 6_400, unit: "L" }]);
    expect(statValue(model, "Steam")).toBe("320 L/t");
  });

  it("quotes the biggest build in the picker blurb", () => {
    expect(getPowerSource("railcraft-solid-boiler")?.blurb).toBe(
      "Up to 28,800 L/s of steam from any furnace fuel.",
    );
  });

  it("answers a search for railcraft and one for creosote", () => {
    expect(searchPowerSources("railcraft").map((hit) => hit.source.id)).toEqual([
      "railcraft-solid-boiler",
      "railcraft-liquid-boiler",
    ]);
    const creosote = searchPowerSources("creosote").map((hit) => hit.source.id);
    expect(creosote).toContain("railcraft-liquid-boiler");
    expect(creosote).not.toContain("railcraft-solid-boiler");
  });
});
