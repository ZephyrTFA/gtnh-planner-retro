/**
 * Water generation: the machines that fill a plan with water out of the world
 * rather than out of a recipe. None of the four is in the recipe dataset (the
 * oracle reads GregTech recipe maps, and these mods have none), so each is a
 * power card owning a synthesized recipe, like the boilers.
 *
 * Humidity is the biome's own `rainingStrength`, a constant per biome that
 * both GregTech and Railcraft read straight off it. The dial is the player's
 * claim about where the machine stands; the planner never simulates weather
 * except where the mod itself gates generation on rain.
 */
import { msg } from "@/lib/i18n";
import { buildPowerSettingsReader, type PowerModel, type PowerSourceDefinition } from "../types";
import { formatAmount, liters, percent, powerText, stat } from "./helpers";

/** The game computes every rate here in float32; Math.fround is that cast. */
const f = Math.fround;

/** Humidity as the game holds it: the dial is a whole percent, the field is a float. */
function humidityOf(read: ReturnType<typeof buildPowerSettingsReader>): number {
  return f(read.number("humidity") / 100);
}

/**
 * MTESteamWaterPump (gregtech-5.09.54.265.jar): a 4x3x3 pump that burns
 * 1,500 L/s of plain steam (`tryConsumeSteam` drains `Materials.Steam`, never
 * a hotter grade) and outputs `(int)(humidity * 1500f * tier)` L/s, where the
 * tier is the frame blocks: Bronze 1, Steel 2. A build under 250 L/s is
 * raised to 250 unless the pump stands in Venus, Mercury, Mars, the Moon or
 * the Nether, which get no floor.
 */
const PUMP_STEAM_PER_SECOND = 1500;
const PUMP_BASE_WATER = 1500;
const PUMP_MINIMUM_WATER = 250;

const PUMP_FRAMES = [
  { key: "bronze", label: "Bronze", tier: 1 },
  { key: "steel", label: "Steel", tier: 2 },
];

/** Java's `(int)(humidity * 1500f * tier)`, float32 steps and all. */
function pumpWaterPerSecond(humidity: number, tier: number): number {
  return Math.trunc(f(f(humidity) * PUMP_BASE_WATER) * tier);
}

const steamWaterPump: PowerSourceDefinition = {
  id: "steam-water-pump",
  name: "Water Pump",
  group: "water",
  unlock: "LV",
  blurb: msg("Turns steam into water at the biome's humidity."),
  settings: [
    {
      type: "select",
      id: "frame",
      label: msg("Frames"),
      options: PUMP_FRAMES.map(({ key, label }) => ({ key, label })),
      defaultKey: "bronze",
    },
    {
      type: "number",
      id: "humidity",
      label: msg("Humidity"),
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 70,
      unit: "%",
    },
    {
      type: "toggle",
      id: "minimum",
      label: msg("250 L/s floor"),
      defaultOn: true,
    },
  ],
  compute(read): PowerModel {
    const frame = PUMP_FRAMES.find((entry) => entry.key === read.select("frame")) ?? PUMP_FRAMES[0];
    const made = pumpWaterPerSecond(humidityOf(read), frame.tier);
    const floored = read.on("minimum");
    const water = floored && made <= PUMP_MINIMUM_WATER ? PUMP_MINIMUM_WATER : made;
    const warnings: string[] = [];
    if (water === 0) {
      warnings.push(powerText(msg("A dry biome gives this pump no water, and it still burns its steam.")));
    }
    if (!floored && made < PUMP_MINIMUM_WATER) {
      warnings.push(powerText(msg("Only Venus, Mercury, Mars, the Moon and the Nether run without the 250 L/s floor.")));
    }
    return {
      euPerTick: 0,
      inputs: [liters("Steam", PUMP_STEAM_PER_SECOND)],
      outputs: water > 0 ? [liters("Water", water)] : [],
      stats: [
        stat(msg("Water"), `${formatAmount(water)} L/s`),
        stat(msg("Steam"), `${formatAmount(PUMP_STEAM_PER_SECOND)} L/s`),
        stat(msg("Water per steam"), percent(water / PUMP_STEAM_PER_SECOND)),
      ],
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  },
};

/**
 * TileTankWater (Railcraft-9.17.36.jar): the 5x5x5 Water Tank multiblock,
 * whose blocks the pack displays as "Water Tank Siding". The master adds
 * `max(1, floor_float(10f * humidity * modifier))` mB every 8 ticks, so 2.5
 * refills a second. The modifier is 0.5 with no open sky above the tank, and
 * otherwise 3 while it rains (0.5 while it snows). Rain only matters in the
 * open: a roofed tank ignores the weather.
 */
const TANK_BASE_REFILL = 10;
const TANK_REFILL_PER_SECOND = 20 / 8;

const TANK_SKY = [
  { key: "open", label: msg("Open"), modifier: 1 },
  { key: "raining", label: msg("Open, raining"), modifier: 3 },
  { key: "snowing", label: msg("Open, snowing"), modifier: 0.5 },
  { key: "roofed", label: msg("Roofed"), modifier: 0.5 },
];

function tankRefillPerCycle(humidity: number, modifier: number): number {
  const whole = Math.floor(f(f(humidity) * TANK_BASE_REFILL) * modifier);
  return whole < 1 ? 1 : whole;
}

const railcraftWaterTank: PowerSourceDefinition = {
  id: "railcraft-water-tank",
  name: "Water Tank",
  group: "water",
  unlock: "LV",
  blurb: msg("125 tank blocks that fill themselves out of the weather."),
  settings: [
    {
      type: "number",
      id: "humidity",
      label: msg("Humidity"),
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 70,
      unit: "%",
    },
    {
      type: "select",
      id: "sky",
      label: msg("Sky"),
      options: TANK_SKY.map(({ key, label }) => ({ key, label })),
      defaultKey: "open",
    },
  ],
  compute(read): PowerModel {
    const sky = TANK_SKY.find((entry) => entry.key === read.select("sky")) ?? TANK_SKY[0];
    const perCycle = tankRefillPerCycle(humidityOf(read), sky.modifier);
    const perSecond = perCycle * TANK_REFILL_PER_SECOND;
    const warnings: string[] = [];
    if (humidityOf(read) === 0) {
      warnings.push(powerText(msg("Even a dry biome drips 1 mB every 8 ticks.")));
    }
    if (sky.key === "roofed") {
      warnings.push(powerText(msg("A roof halves the refill and keeps the rain out.")));
    }
    return {
      euPerTick: 0,
      inputs: [],
      outputs: [liters("Water", perSecond)],
      stats: [
        stat(msg("Water"), `${formatAmount(perSecond)} L/s`),
        stat(msg("Refill"), `${formatAmount(perCycle)} mB / 8t`),
        stat(msg("Structure"), "5x5x5"),
      ],
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  },
};

/**
 * TileReservoir (EnderIO-2.10.51.jar): while its 2,000 mB output tank has
 * room, the master's regen tank pushes a full bucket in every 20 ticks. The
 * size of the structure buys storage, never rate: only the master generates,
 * and this build of EnderIO reads neither rain nor biome.
 */
const RESERVOIR_PER_SECOND = 1000;
const RESERVOIR_TANK_MILLIBUCKETS = 2000;

const enderioReservoir: PowerSourceDefinition = {
  id: "enderio-reservoir",
  name: "Reservoir",
  group: "water",
  unlock: "HV",
  blurb: msg("One bucket a second, with nothing in."),
  settings: [],
  compute(): PowerModel {
    return {
      euPerTick: 0,
      inputs: [],
      outputs: [liters("Water", RESERVOIR_PER_SECOND)],
      stats: [
        stat(msg("Water"), `${formatAmount(RESERVOIR_PER_SECOND)} L/s`),
        stat(msg("Tank"), `${formatAmount(RESERVOIR_TANK_MILLIBUCKETS)} mB`),
        stat(msg("Structure"), powerText(msg("Any size"))),
      ],
      warnings: [powerText(msg("Generation stops while its output tank cannot drain."))],
    };
  },
};

/**
 * TileEntityThirstyTank (Automagy-0.29.8-GTNH.jar). Two real water paths:
 * beside a water source block it adds a full 1,000 mB every drink without
 * draining the block, because the pack ships `thirstytank_preserve_water_source`
 * on; and open to the sky while it rains it takes 10 mB every 5 ticks. A drink
 * takes 30 ticks, or 20 with a Glyph of the Guzzler (drinkRate * 0.65, rounded).
 * The Glyph of the Reservoir doubles the 16 bucket buffer to 32; the buffer
 * never gates the rate, so the card states the base and carries no knob for it.
 */
const THIRSTY_DRINK_TICKS = 30;
const THIRSTY_DRINK_TICKS_GUZZLER = Math.round(THIRSTY_DRINK_TICKS * 0.65);
const THIRSTY_BUCKET_MILLIBUCKETS = 1000;
const THIRSTY_RAIN_PER_SECOND = (10 / 5) * 20;

const THIRSTY_SUPPLY = [
  { key: "source", label: msg("Source block") },
  { key: "rain", label: msg("Rain, open to sky") },
  { key: "none", label: msg("None") },
];

const thirstyTank: PowerSourceDefinition = {
  id: "thirsty-tank",
  name: "Thirsty Tank",
  group: "water",
  unlock: "ULV",
  blurb: msg("Drinks a water source block without using it up."),
  settings: [
    {
      type: "select",
      id: "supply",
      label: msg("Supply"),
      options: THIRSTY_SUPPLY,
      defaultKey: "source",
    },
    {
      type: "toggle",
      id: "guzzler",
      label: msg("Glyph of the Guzzler"),
      defaultOn: false,
      enabledWhen: { settingId: "supply", equals: "source" },
    },
  ],
  compute(read): PowerModel {
    const supply = read.select("supply");
    const drinkTicks = read.on("guzzler") ? THIRSTY_DRINK_TICKS_GUZZLER : THIRSTY_DRINK_TICKS;
    const perSecond =
      supply === "source"
        ? (THIRSTY_BUCKET_MILLIBUCKETS / drinkTicks) * 20
        : supply === "rain"
          ? THIRSTY_RAIN_PER_SECOND
          : 0;
    const warnings: string[] = [];
    if (supply === "none") {
      warnings.push(powerText(msg("Nothing to drink: no source block beside it and no rain.")));
    }
    if (supply === "rain") {
      warnings.push(powerText(msg("Only fills while it actually rains.")));
    }
    return {
      euPerTick: 0,
      inputs: [],
      outputs: perSecond > 0 ? [liters("Water", perSecond)] : [],
      stats: [
        stat(msg("Water"), `${formatAmount(perSecond)} L/s`),
        ...(supply === "source"
          ? [stat(msg("One drink"), `${formatAmount(THIRSTY_BUCKET_MILLIBUCKETS)} mB / ${drinkTicks}t`)]
          : []),
        stat(msg("Tank"), "16 buckets"),
      ],
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  },
};

export const waterSources: PowerSourceDefinition[] = [
  thirstyTank,
  railcraftWaterTank,
  steamWaterPump,
  enderioReservoir,
];
