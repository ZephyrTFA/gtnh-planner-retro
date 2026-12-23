import { describe, expect, it } from "vitest";
import { getPowerSource } from "../registry";
import { searchPowerSources } from "../power-search";
import { buildPowerSettingsReader } from "../types";

/**
 * The water generators against the pack's own Java: MTESteamWaterPump in
 * gregtech-5.09.54.265.jar, TileTankWater in Railcraft-9.17.36.jar,
 * TileReservoir in EnderIO-2.10.51.jar and TileEntityThirstyTank in
 * Automagy-0.29.8-GTNH.jar. Every rate is float32 math in the game, so the
 * truncated values below are the machine's, not a rounding accident.
 */
function compute(sourceId: string, settings: Record<string, string> = {}) {
  const source = getPowerSource(sourceId);
  if (!source) {
    throw new Error(`No power source ${sourceId}`);
  }
  return source.compute(buildPowerSettingsReader(source, settings));
}

function flow(model: ReturnType<typeof compute>, name: string): number | undefined {
  return [...model.inputs, ...model.outputs].find((line) => line.name === name)?.perSecond;
}

describe("Water Pump (MTESteamWaterPump)", () => {
  it("burns 1,500 L/s of plain steam and makes the biome's share of it back", () => {
    const model = compute("steam-water-pump", { frame: "bronze", humidity: "70" });
    expect(model.inputs).toEqual([{ name: "Steam", perSecond: 1500, unit: "L" }]);
    // 0.7f is 0.69999998..., but the float product rounds back to 1050 before
    // the (int) cast, which is what the machine actually outputs.
    expect(model.outputs).toEqual([{ name: "Water", perSecond: 1050, unit: "L" }]);
  });

  it("doubles the water on steel frames from the same steam", () => {
    const model = compute("steam-water-pump", { frame: "steel", humidity: "70" });
    expect(model.outputs[0].perSecond).toBe(2100);
    expect(flow(model, "Steam")).toBe(1500);
  });

  it("lands on whole thousands where the float has nothing to hide", () => {
    expect(compute("steam-water-pump", { frame: "steel", humidity: "100" }).outputs[0].perSecond).toBe(3000);
    expect(compute("steam-water-pump", { frame: "bronze", humidity: "33" }).outputs[0].perSecond).toBe(495);
  });

  it("raises a thin build to 250 L/s unless the dimension gives no floor", () => {
    expect(compute("steam-water-pump", { frame: "bronze", humidity: "10" }).outputs[0].perSecond).toBe(250);
    const dry = compute("steam-water-pump", { frame: "bronze", humidity: "10", minimum: "0" });
    expect(dry.outputs[0].perSecond).toBe(150);
  });

  it("burns its steam even where the biome gives it no water at all", () => {
    const model = compute("steam-water-pump", { frame: "bronze", humidity: "0", minimum: "0" });
    expect(model.outputs).toEqual([]);
    expect(model.inputs[0].perSecond).toBe(1500);
    expect(model.warnings?.length).toBeGreaterThan(0);
  });
});

describe("Water Tank (TileTankWater)", () => {
  it("uses ten percent humidity steps and orders roof cover from worst to best", () => {
    const source = getPowerSource("railcraft-water-tank");
    expect(source?.settings.find((setting) => setting.id === "humidity")).toMatchObject({ step: 10 });
    expect(source?.settings.find((setting) => setting.id === "sky")).toMatchObject({
      defaultKey: "open",
      options: [{ key: "roofed" }, { key: "snowing" }, { key: "open" }, { key: "raining" }],
    });
  });

  it("refills floor(10f * humidity) mB every 8 ticks in the open", () => {
    // 0.7f is 0.69999998..., the float product rounds back to 7, and
    // floor_float keeps 7: 7 mB per 8 ticks is 17.5 L/s.
    const model = compute("railcraft-water-tank", { humidity: "70", sky: "open" });
    expect(model.outputs).toEqual([{ name: "Water", perSecond: 17.5, unit: "L" }]);
    expect(model.inputs).toEqual([]);
  });

  it("triples the refill in the rain and halves it under a roof or in snow", () => {
    expect(compute("railcraft-water-tank", { humidity: "70", sky: "raining" }).outputs[0].perSecond).toBe(52.5);
    const roofed = compute("railcraft-water-tank", { humidity: "70", sky: "roofed" });
    expect(roofed.outputs[0].perSecond).toBe(7.5);
    expect(roofed.warnings).toBeUndefined();
    expect(compute("railcraft-water-tank", { humidity: "70", sky: "snowing" }).outputs[0].perSecond).toBe(7.5);
  });

  it("drips at least 1 mB a cycle in a biome with no humidity", () => {
    const model = compute("railcraft-water-tank", { humidity: "0", sky: "open" });
    expect(model.outputs[0].perSecond).toBe(2.5);
    expect(model.warnings?.length).toBeGreaterThan(0);
  });

  it("fills its own tank at the wet end of the ladder", () => {
    expect(compute("railcraft-water-tank", { humidity: "100", sky: "raining" }).outputs[0].perSecond).toBe(75);
  });
});

describe("Reservoir (TileReservoir)", () => {
  it("makes a bucket a second with nothing in and no knob to turn", () => {
    const model = compute("enderio-reservoir");
    expect(model.inputs).toEqual([]);
    expect(model.outputs).toEqual([{ name: "Water", perSecond: 1000, unit: "L" }]);
    expect(getPowerSource("enderio-reservoir")?.settings).toEqual([]);
  });
});

describe("Thirsty Tank (TileEntityThirstyTank)", () => {  it("drinks 1,000 mB every 30 ticks off a source block it never empties", () => {
    const model = compute("thirsty-tank", { supply: "source" });
    expect(model.outputs).toEqual([{ name: "Water", perSecond: (1000 / 30) * 20, unit: "L" }]);
  });

  it("cuts the drink to 20 ticks with a Glyph of the Guzzler", () => {
    expect(compute("thirsty-tank", { supply: "source", guzzler: "1" }).outputs[0].perSecond).toBe(1000);
  });

  it("takes 10 mB every 5 ticks of rain and nothing when it has neither", () => {
    expect(compute("thirsty-tank", { supply: "rain" }).outputs[0].perSecond).toBe(40);
    const none = compute("thirsty-tank", { supply: "none" });
    expect(none.outputs).toEqual([]);
    expect(none.warnings?.length).toBeGreaterThan(0);
  });
});

describe("the picker's search", () => {
  it("answers water with all four generators, and steam with the pump", () => {
    const ids = searchPowerSources("water").map((hit) => hit.source.id);
    expect(ids).toEqual(expect.arrayContaining([
      "steam-water-pump",
      "railcraft-water-tank",
      "enderio-reservoir",
      "thirsty-tank",
    ]));
    expect(searchPowerSources("steam").map((hit) => hit.source.id)).toContain("steam-water-pump");
  });
});
