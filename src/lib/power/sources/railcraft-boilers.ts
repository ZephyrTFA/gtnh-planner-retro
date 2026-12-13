/**
 * The Railcraft boiler multiblocks: a layer of fireboxes with boiler tanks
 * stacked on top (TileBoilerFireboxSolid / TileBoilerFireboxFluid above
 * SteamBoiler). The build decides everything: `getFuelPerCycle` and
 * `convertSteam` both read the pattern's tank count, so a bigger boiler burns
 * more fuel AND makes more steam, and a taller one takes longer to heat up.
 *
 * One cycle is 16 ticks on low pressure tanks and 8 on high pressure
 * (`BoilerPattern.ticksPerCycle`), and a cycle converts `tanks x heat / 500`
 * litres of water into 160 times that in steam. High pressure therefore makes
 * four times the steam per tank: it reaches 1,000 C instead of 500 C, and it
 * cycles twice as fast.
 *
 * Fuel is billed in the game's own heat units: a solid fuel is worth its
 * furnace burn time (`FuelPlugin.getBurnTime`), a liquid one its registered
 * heat per bucket (`FuelManager.getBoilerFuelValue`), and a cycle needs
 * `getFuelPerCycle` of them. The pack ships `fuelPerSteamMultiplier` at 1.0,
 * so that factor is left out.
 */
import { msg } from "@/lib/i18n";
import { powerPlannerData } from "../planner-data";
import type { PowerModel, PowerSelectOption, PowerSourceDefinition } from "../types";
import { formatAmount, items, liters, powerText, stat, templatedBlurb } from "./helpers";

/** Litres of water one tank converts per cycle at full heat, and the ratio every GTNH boiler keeps. */
const WATER_PER_TANK_CYCLE_L = 1;
const STEAM_PER_WATER_L = 160;
/** SteamBoiler.increaseHeat's step, in degrees per tick for a one-tank stack. */
const HEAT_STEP = 0.05;
/** RailcraftConfig.fuelPerSteamMultiplier, as the pack ships it. */
const FUEL_PER_STEAM_MULTIPLIER = 1;

interface RailcraftBuild {
  /** Tanks in the stack: the pattern's width x width x tank layers. */
  key: string;
  tanks: number;
  label: string;
}

/** The six patterns `TileBoiler` builds, from buildMap(width, tankHeight, ...). */
const BUILDS: RailcraftBuild[] = [
  { key: "1", tanks: 1, label: "1 tank (1x1 base)" },
  { key: "8", tanks: 8, label: "8 tanks (2x2 base,2 layers)" },
  { key: "12", tanks: 12, label: "12 tanks (2x2 base,3 layers)" },
  { key: "18", tanks: 18, label: "18 tanks (3x3 base,2 layers)" },
  { key: "27", tanks: 27, label: "27 tanks (3x3 base,3 layers)" },
  { key: "36", tanks: 36, label: "36 tanks (3x3 base,4 layers)" },
];

interface RailcraftPressure {
  key: string;
  label: string;
  cycleTicks: number;
  maxHeat: number;
}

/** TileBoilerTankLow / TileBoilerTankHigh: the pattern's ticksPerCycle and maxHeat. */
const PRESSURES: RailcraftPressure[] = [
  { key: "low", label: "Low pressure (500 C)", cycleTicks: 16, maxHeat: 500 },
  { key: "high", label: "High pressure (1000 C)", cycleTicks: 8, maxHeat: 1000 },
];

/**
 * The fluids the pack registers with Railcraft's FuelManager: Railcraft's own
 * (ModuleCore.addLiquidFuels, at the shipped 1.0 multipliers), GT++'s bio
 * diesel (HandlerRailcraft.postInit) and EnderIO's three IMC registrations
 * (per-cycle RF / 10 x total burn time, at the shipped config). Railcraft's
 * coal fuel is absent because nothing in the pack registers a "coal" fluid,
 * and lava is not a boiler fuel here at all.
 */
const LIQUID_FUELS: Array<{ name: string; heatPerBucket: number }> = [
  { name: "Creosote Oil", heatPerBucket: 6_400 },
  { name: "Ethanol", heatPerBucket: 16_000 },
  { name: "Biofuel", heatPerBucket: 16_000 },
  { name: "Bio Diesel", heatPerBucket: 16_000 },
  { name: "Hootch", heatPerBucket: 36_000 },
  { name: "Fuel", heatPerBucket: 48_000 },
  { name: "Blazing Pyrotheum", heatPerBucket: 64_000 },
  { name: "Rocket Fuel", heatPerBucket: 112_000 },
  { name: "Fire Water", heatPerBucket: 120_000 },
];

/** Any item the furnace would burn: the table's euPerItem IS its burn time in ticks. */
const SOLID_FUELS = powerPlannerData.boilerFuels.bronzeSolid;

/** SteamBoiler.getFuelPerCycle: the heat one cycle of the whole stack needs. */
function fuelHeatPerCycle(tanks: number, maxHeat: number): number {
  let fuel = 8;
  fuel -= tanks * 8 * 0.0125;
  fuel += 0.8 * Math.min(maxHeat / 500, 1);
  fuel += 4 * (maxHeat / 1000);
  return fuel * tanks * FUEL_PER_STEAM_MULTIPLIER;
}

/**
 * Ticks from the boiler's cold 20 C to its pattern's ceiling, replaying
 * SteamBoiler.increaseHeat: the step shrinks with the stack size and as the
 * heat nears the ceiling, so a big high pressure boiler takes hours. Cached
 * because a card computes it on every repaint.
 */
const warmUpCache = new Map<string, number>();

function warmUpTicks(tanks: number, maxHeat: number): number {
  const key = `${tanks}:${maxHeat}`;
  const cached = warmUpCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  let heat = 20;
  let ticks = 0;
  while (heat < maxHeat) {
    const change = HEAT_STEP + ((maxHeat - heat) / maxHeat) * HEAT_STEP * 3;
    heat = Math.min(maxHeat, heat + change / tanks);
    ticks++;
  }
  warmUpCache.set(key, ticks);
  return ticks;
}

function formatWarmUp(seconds: number): string {
  const whole = Math.round(seconds);
  if (whole < 60) {
    return `${whole}s`;
  }
  if (whole < 3_600) {
    return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
  }
  return `${Math.floor(whole / 3_600)}h ${String(Math.floor((whole % 3_600) / 60)).padStart(2, "0")}m`;
}

interface RailcraftBoilerSpec {
  id: string;
  name: string;
  blurb: string;
  /** The firebox's own tier: both ride an assembler casing. */
  unlock: string;
  solid: boolean;
  defaultFuel: string;
  /** A sentence the card adds about how this firebox takes its fuel. */
  fuelNote: string;
}

const SPECS: RailcraftBoilerSpec[] = [
  {
    id: "railcraft-solid-boiler",
    name: "Solid Fueled Railcraft Boiler",
    blurb: msg("Up to {amount} L/s of steam from any furnace fuel."),
    unlock: "LV",
    solid: true,
    defaultFuel: "Coal",
    fuelNote: msg("Pulls fuel only from inventories of 27 slots or more: chests and barrels, not drawers."),
  },
  {
    id: "railcraft-liquid-boiler",
    name: "Liquid Fueled Railcraft Boiler",
    blurb: msg("Up to {amount} L/s of steam from creosote, biofuel or refined fuel."),
    unlock: "LV",
    solid: false,
    defaultFuel: "Creosote Oil",
    fuelNote: msg("Takes no lava: only the fuels on this list burn in it."),
  },
];

/** The biggest build the boiler can be: 36 high pressure tanks. */
const TOP_STEAM_PER_SECOND =
  ((36 * (1_000 / 500) * WATER_PER_TANK_CYCLE_L * STEAM_PER_WATER_L) / 8) * 20;

function buildRailcraftBoiler(spec: RailcraftBoilerSpec): PowerSourceDefinition {
  const fuelOptions: PowerSelectOption[] = (
    spec.solid
      ? SOLID_FUELS.map((entry) => entry.name)
      : LIQUID_FUELS.map((entry) => entry.name)
  ).map((name) => ({ key: name, label: name }));

  return {
    id: spec.id,
    name: spec.name,
    group: "steam",
    unlock: spec.unlock,
    ...templatedBlurb(spec.blurb, { amount: formatAmount(TOP_STEAM_PER_SECOND) }),
    settings: [
      {
        type: "select",
        id: "build",
        label: msg("Size"),
        options: BUILDS.map(({ key, label }) => ({ key, label })),
        defaultKey: "1",
      },
      {
        type: "select",
        id: "pressure",
        label: msg("Tanks"),
        options: PRESSURES.map(({ key, label }) => ({ key, label })),
        defaultKey: "low",
      },
      {
        type: "select",
        id: "fuel",
        label: msg("Fuel"),
        options: fuelOptions,
        defaultKey: spec.defaultFuel,
      },
    ],
    compute(read): PowerModel {
      const build = BUILDS.find((entry) => entry.key === read.select("build")) ?? BUILDS[0];
      const pressure = PRESSURES.find((entry) => entry.key === read.select("pressure")) ?? PRESSURES[0];
      const cyclesPerSecond = 20 / pressure.cycleTicks;
      // SteamBoiler.getHeatLevel at the pattern's ceiling: 1.0 low, 2.0 high.
      const heatLevel = pressure.maxHeat / 500;
      const waterPerSecond = build.tanks * heatLevel * WATER_PER_TANK_CYCLE_L * cyclesPerSecond;
      const steamPerSecond = waterPerSecond * STEAM_PER_WATER_L;
      const heatPerSecond = fuelHeatPerCycle(build.tanks, pressure.maxHeat) * cyclesPerSecond;

      let fuelName: string;
      let fuelPerSecond: number;
      if (spec.solid) {
        const entry = SOLID_FUELS.find((row) => row.name === read.select("fuel")) ?? SOLID_FUELS[0];
        const burnTime = entry.euPerItem ?? 0;
        fuelName = entry.name;
        fuelPerSecond = burnTime > 0 ? heatPerSecond / burnTime : 0;
      } else {
        const entry = LIQUID_FUELS.find((row) => row.name === read.select("fuel")) ?? LIQUID_FUELS[0];
        fuelName = entry.name;
        fuelPerSecond = (heatPerSecond / entry.heatPerBucket) * 1_000;
      }

      const warnings = [powerText(spec.fuelNote)];
      if (pressure.key === "high") {
        warnings.push(
          powerText(msg("Water into a dry boiler over 300 C makes it explode: let it cool first.")),
        );
      }

      return {
        euPerTick: 0,
        inputs: [
          spec.solid
            ? items(fuelName, fuelPerSecond)
            : liters(fuelName, fuelPerSecond),
          liters("Water", waterPerSecond),
        ],
        outputs: [liters("Steam", steamPerSecond)],
        stats: [
          stat(msg("Steam"), `${formatAmount(steamPerSecond / 20)} L/t`),
          stat(msg("Warm-up"), formatWarmUp(warmUpTicks(build.tanks, pressure.maxHeat) / 20)),
          stat(
            msg("Fuel per hour"),
            `${formatAmount(fuelPerSecond * 3_600)}${spec.solid ? "" : " L"}`,
          ),
        ],
        warnings,
      };
    },
  };
}

export const railcraftBoilerSources: PowerSourceDefinition[] = SPECS.map(buildRailcraftBoiler);
