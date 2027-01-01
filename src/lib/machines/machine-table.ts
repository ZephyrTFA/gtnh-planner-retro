/**
 * Curated machine behaviour: what each multiblock does to a recipe.
 *
 * A recipe export carries ingredients, duration and EU/t, but not what the
 * machine does to them (pipe casings buying a chem plant parallels, coils
 * speeding it up, perfect overclocks). That lives in each multiblock's Java
 * code, so it is written down here. Tooltip scraping is not trusted for these
 * values: tooltips are prose, and it produced right-shaped but wrong numbers
 * (a heat capacity on coils for machines with no heat mechanic).
 *
 * Entries are transcribed from ShadowTheAge's GTNH calculator
 * (https://github.com/ShadowTheAge/gtnh, MIT) and audited against the
 * GT5-Unofficial source (local clone: C:\Users\jack\gtnh-sources\GT5-Unofficial).
 * Where they disagree the mod source wins, the entry says so, and
 * `machine-table.test.ts` lists it under DIVERGES_FROM_REFERENCE. Indexing
 * differences from the reference:
 *
 *   - Their voltage tiers start at LV = 0; ours at ULV = 0. Their
 *     `recipe.voltageTier + 1` is our `ctx.voltageTier`.
 *   - Their `speed` is a throughput multiplier (2 = twice as fast); our
 *     duration multiplier is `1 / speed`.
 *
 * Machines absent from this table keep the dataset's values, so partial
 * coverage is safe. Add entries only once verified; do not guess.
 *
 * `machine-table.test.ts` checks every entry against
 * `__fixtures__/reference-coefficients.json` (the reference's definitions
 * evaluated over a grid of tiers and choices); that test says how to
 * regenerate it.
 */
import { msg, t } from "@/lib/i18n";
import type { MachineConfigControl, Recipe, RecipeOutput } from "@/lib/model/types";
import { TGS_TICKS, getTgsControls } from "./tree-growth-simulator";
import { getVatControls, getVatGateReason } from "./bacterial-vat";
import { EEC_CONTROLS, EEC_MODE } from "./extreme-entity-crusher";
import { neutronActivatorSpeed, quantiseNeutronActivatorDuration } from "./neutron-activator";
import {
  GT_TIER_NAMES,
  GT_V,
  GT_VP,
  gtTier,
  gtnlSteamBaseDurationModifier,
  gtnlSteamBaseEuDiscount,
  gtnlSteamOcCount,
  gtnlSteamOverclocks,
  gtnlSteamTicks,
} from "./gtnl-steam";
import { HILE_SOURCE_CONTROL, hileSourceAt, normalizeHileSettings } from "./hile";
import { PRASS_NORMAL_CASING, PRASS_PRECISE_CASING, PRASS_MACHINE_CASING, prassInputVoltageLimit } from "./precise-assembler";

/**
 * How a machine spends each step of spare voltage, mirroring the reference's
 * `StandardOverclocker`. Every step costs the same voltage headroom:
 *
 *   - A perfect step divides duration by `multiplier` and multiplies EU/t by
 *     the same (usually 4), so total energy is unchanged.
 *   - A normal step (the GTNH default) halves duration and quadruples EU/t,
 *     so the recipe costs twice the energy.
 *
 * Perfect steps come first, up to `maxPerfect`, then normal ones up to
 * `maxNormal`. `{ maxPerfect: 0, maxNormal: 0 }` cannot overclock.
 */
export interface OverclockRule {
  maxPerfect: number;
  maxNormal: number;
  /** Speed factor of a perfect step: what duration is divided by. */
  multiplier: number;
  /**
   * EU/t factor of a perfect step when it differs from the speed factor
   * (default `multiplier`). The game's `OverclockCalculator` always charges
   * `eutIncreasePerOC` (4 for every non-fusion machine), so an arc furnace
   * electrode with a speed factor of 2 still pays 4x per step.
   */
  euMultiplier?: number;
}

export const OVERCLOCK = {
  /** 2x speed for 4x EU/t on every step. */
  normal: (): OverclockRule => ({ maxPerfect: 0, maxNormal: Infinity, multiplier: 4 }),
  /** 4x speed for 4x EU/t, total energy unchanged. */
  perfect: (maxPerfect = Infinity, multiplier = 4): OverclockRule => ({
    maxPerfect,
    maxNormal: 0,
    multiplier,
  }),
  /** Perfect while they last, then normal. */
  perfectThenNormal: (maxPerfect = Infinity): OverclockRule => ({
    maxPerfect,
    maxNormal: Infinity,
    multiplier: 4,
  }),
  /** Duration divided by `speedFactor`, EU/t times 4, on every step. */
  custom: (speedFactor: number): OverclockRule => ({
    maxPerfect: Infinity,
    maxNormal: 0,
    multiplier: speedFactor,
    euMultiplier: 4,
  }),
  /** Extra voltage buys nothing. */
  none: (): OverclockRule => ({ maxPerfect: 0, maxNormal: 0, multiplier: 4 }),
} as const;

/**
 * Blast furnace family. Coil heat above the recipe's required heat buys perfect
 * overclocks, then normal ones. `overclock.ts` resolves this because only it
 * knows the recipe's heat requirement.
 */
export const HEAT_OVERCLOCK = "heat" as const;

export type OverclockSpec = OverclockRule | typeof HEAT_OVERCLOCK;

export interface MachineContext {
  /**
   * Zero-based index of the selected tier for one of our machine config
   * controls, e.g. `tier("heatingCoil")` is 0 for cupronickel and 3 for TPV.
   * Returns 0 when the recipe carries no such control.
   */
  tier: (controlId: string) => number;
  /**
   * The numeric value behind a count knob, e.g. `value("plasmaMixerParallels")`
   * is 256, not the position of 256 in the list. The reference states some
   * choices as raw counts with a minimum rather than as a tier ladder, and
   * their formulas read the count, so those must not use `tier`.
   */
  value: (controlId: string) => number;
  /**
   * Voltage tier ordinal of the tier the machine runs at, counting ULV as 0
   * and LV as 1. Equals the reference's `voltageTier + 1`.
   */
  voltageTier: number;
  /**
   * The hatches' whole power, V x A of every hatch (`getMaxInputEu()`), which
   * Twist Space machines turn into a tier (`tstPowerTierCovering`,
   * `tstPowerTierWithin`). Optional because test harnesses omit it.
   */
  totalPowerEuT?: number;
  /**
   * The voltage tier of the installed energy hatches themselves, not of their
   * sum: `MTEHatchEnergy.getTierForStructure()`, which is what a structure
   * check compares against (the Large Fluid Extractor's glass). Stacked hatches
   * raise `voltageTier` without raising this. Optional because test harnesses
   * omit it, and a singleblock has no hatches.
   */
  hatchTier?: number;
  /**
   * Voltage tier ordinal of the recipe's own EU/t draw, for the machines whose
   * discounts compare against the recipe rather than the hatch (the Mega Alloy
   * Blast Smelter). Optional because test harnesses omit it.
   */
  recipeVoltageTier?: number;
  /**
   * The recipe's own EU/t, GT's `recipe.mEUt`, also on a steam card whose eut
   * is zeroed. Optional because test harnesses omit it.
   */
  recipeEuT?: number;
  /**
   * The recipe's special value, for the machines whose coefficients read it as
   * something other than heat (the Naquadah Fuel Refinery's minimum field
   * restriction coil tier). Optional because test harnesses omit it, so a
   * formula must state its own default.
   */
  recipeSpecialValue?: number;
  /** Original recipe map, retained when a handler replaces the machine name. */
  recipeMap?: string;
  /** The recipe itself, for machines whose rules read more than its numbers (the Bacterial Vat's glass). */
  recipe?: Partial<Recipe>;
  /** The node's raw settings, by control id. */
  settings?: Record<string, string>;
}

type Coefficient = number | ((ctx: MachineContext) => number);

/** A gate reason with values: `key` is msg()-marked English with {placeholders}. */
export interface RecipeGateMessage {
  key: string;
  vars: Record<string, string | number>;
}

export interface MachineBehaviour {
  /**
   * A source-verified machine-specific whole/sub-tick rounding rule. Below one
   * tick the result stands for the banked parallels: 1/2 is two runs a tick.
   */
  quantiseDuration?: (durationTicks: number, ctx: MachineContext) => number;
  /**
   * The machine's own fixed cycle in ticks. It never reads the recipe's
   * duration, so the recipe's amounts are per cycle and this replaces the
   * duration the recipe or any handler states (`applyMachineHandlerToRecipe`).
   */
  cycleTicks?: number;
  /** Throughput multiplier: 2 means the recipe finishes in half the time. */
  speed?: Coefficient;
  /**
   * Duration multiplier exactly as the mod computes it (0.5 means half the
   * time), used instead of `speed` so a truncated tick count matches Java's
   * floating point bit for bit.
   */
  durationModifier?: Coefficient;
  /** EU/t multiplier applied before parallels. */
  power?: Coefficient;
  /** Parallels the structure offers, before the voltage has to pay for them. */
  parallels?: Coefficient;
  overclock: OverclockSpec | ((ctx: MachineContext) => OverclockSpec);
  /**
   * Marks a singleblock family. The table is otherwise multiblocks only, and
   * two things hang on the difference: a singleblock's overclocks are capped
   * by voltage tier as well as by power, and it cannot bank sub-tick speed as
   * parallels - it sits at the one-tick floor.
   */
  kind?: "single";
  /**
   * Amps the machine works with, giving it `tier voltage x amperage` EU/t to
   * count overclocks against. The arc furnaces are registered at 3A alongside
   * their 300% power usage, which is how a 90 EU/t draw still runs on an LV
   * machine.
   */
  amperage?: number;
  /**
   * Mega-style power (`MegaMultiBlockBase.setProcessingLogicPower`): the pool
   * is `getMaxInputEu()`, the SUM of every hatch's full rating - so even a
   * lone regular hatch contributes its whole 2 amps, with no single-hatch
   * clamp.
   */
  fullPowerPool?: boolean;
  /** `setUnlimitedTierSkips`: a recipe above the hatch tier still starts. */
  unlimitedTierSkip?: boolean;
  /**
   * The machine ignores the vanilla smelt the dataset exports and runs GT's
   * fixed furnace recipe instead (`GT_FURNACE_RECIPE_TICKS` /
   * `GT_FURNACE_RECIPE_EUT`): `MTEMultiFurnace` states its own duration and
   * EU/t and never reads the recipe's. Without this the card draws no power,
   * so it has no energy-hatch chip and no voltage to overclock with.
   */
  runsGtFurnaceRecipe?: boolean;
  /**
   * How a HEAT_OVERCLOCK machine computes its machine heat, transcribed from
   * each machine's `setMachineHeat` call. See `heat.ts`.
   */
  heat?: {
    /** +100 K per voltage tier above MV (the blast furnaces and the Hearth). */
    voltageBonus?: boolean;
    /**
     * The bonus reads the tier of every hatch's whole V x A
     * (`BWUtil.getTier(getMaxInputEu())`, GT Not Leisure), not the summed voltage.
     */
    voltageBonusFromTotalPower?: boolean;
    /** The machine heat from the coil's heat and the node's settings, replacing coil + voltage bonus. */
    machineHeat?: (coilHeat: number, settings: Record<string, string>) => number;
    /** Every step perfect (getPerfectOC), heat steps or not. */
    perfect?: (ctx: MachineContext) => boolean;
    /** Coil heat is counted this many times over (Zyngen: 2). */
    coilHeatMultiplier?: number;
    /** The 5% EU discount per 900 K of excess; default on, Zyngen opts out. */
    discount?: boolean;
  };
  /**
   * Knobs this machine offers that the dataset has no control for. Emitted in
   * the dataset's own control shape so the existing config UI renders them
   * with no changes, and merged over any control of the same id.
   */
  controls?: MachineConfigControl[];
  /**
   * Knobs that depend on the recipe (a tree's tool per output it has, radiation only where a vat recipe needs
   * it). Used instead of `controls` when a recipe is at hand.
   */
  controlsFor?: (recipe: Partial<Recipe>) => MachineConfigControl[];
  /** Resolve legacy choices before both the UI and the solver read controls. */
  normalizeConfig?: (settings: Record<string, string>) => Record<string, string>;
  /**
   * Structural recipe gate independent of how much power the hatches supply:
   * English (msg()-marked), or a key with values for td().
   */
  recipeGate?: (ctx: MachineContext) => string | RecipeGateMessage | undefined;
  /**
   * A steam machine whose name does not say so (the Updraft Kiln, the
   * Primitive Distillation Tower): it burns steam like the "Steam ..." ones.
   */
  burnsSteam?: boolean;
  /**
   * What the machine makes of one output, times the recipe's amount: 0 for an
   * output it voids (the Primitive Distillation Tower past its sixth layer),
   * more for a bonus (the Cracker Hub's coils). `ctx.recipe` is the recipe.
   */
  outputMultiplier?: (output: RecipeOutput, ctx: MachineContext) => number;
  /**
   * The EU discount lands on the overclock calculator only, so the parallel
   * helper still prices each parallel at the recipe's full EU/t (GT Not
   * Leisure sets getEUtDiscount() on the calculator, never on the logic).
   */
  parallelsPayFullEu?: boolean;
  /**
   * Litres of steam a tick for the whole machine, for a steam multiblock that
   * does not bill recipe EU x `power` per parallel (the Large Steam Furnace).
   */
  steamPerTick?: (ctx: MachineContext) => number;
  /** Structural cap on working voltage, before multiplying by supplied amps. */
  inputVoltageTierLimit?: (settings: Record<string, string>) => number;
  /** The controller's unlock tier is not a minimum energy-hatch voltage. */
  recipeTierFromBase?: boolean;
  /**
   * Dataset control ids to drop for this machine: knobs the scraper invented
   * that the machine does not have (e.g. the fluid pipe casing ladder on a
   * machine that takes item pipe casings).
   */
  hidesControls?: string[];
  /** Names this machine also goes by, including the reference's own name. */
  aliases?: string[];
  /** A known gap, carried over from the reference. */
  note?: string;
}

export function resolveCoefficient(
  coefficient: Coefficient | undefined,
  ctx: MachineContext,
  fallback: number,
): number {
  if (coefficient === undefined) {
    return fallback;
  }
  return typeof coefficient === "function" ? coefficient(ctx) : coefficient;
}

const COIL = "heatingCoil";
/**
 * The steam multiblocks' build tier control. Shared with power-report.ts,
 * which reads the selection to bill steam.
 */
export const STEAM_PRESSURE = "steamPressure";
const PIPE = "pipeCasing";
const SOLENOID = "solenoidCoil";
const ITEM_PIPE = "itemPipeCasing";
const ELECTRODE = "arcElectrode";
const SAWBLADE = "sawblade";
const UPGRADE_CHIP = "maceratorUpgrade";
const CONTAINMENT = "containmentBlockTier";
const ELECTROMAGNET = "electromagnet";

/**
 * Builds one of our machine config controls from a plain list of option
 * labels. The option's position IS the value the table's formulas read, so the
 * order here must match the reference's choice list exactly.
 *
 * Icons fall back to a generated id when there is no obvious block to show,
 * which the config UI renders as a labelled slot.
 */
function choiceControl(
  id: string,
  label: string,
  options: Array<string | { label: string; icon: string; name?: string }>,
  defaultIndex = 0,
): MachineConfigControl {
  const tiers = options.map((option, index) => {
    const optionLabel = typeof option === "string" ? option : option.label;
    const icon =
      typeof option === "string" ? `factoryflow:machine_config/${slug(id)}_${index}` : option.icon;
    return {
      key: slug(optionLabel) || `option-${index}`,
      label: optionLabel,
      resource: {
        kind: "item" as const,
        id: icon,
        amount: 1,
        // The block's full name: the config UI also matches icons by name, and
        // a bare "Tin" could land on some other item called Tin.
        displayName: typeof option === "string" ? optionLabel : (option.name ?? optionLabel),
        tooltip: [label],
        consumed: false,
      },
    };
  });

  return {
    id,
    label,
    minimumKey: tiers[0].key,
    defaultKey: tiers[defaultIndex]?.key ?? tiers[0].key,
    tiers,
  };
}

/**
 * A numeric knob the reference models as an unbounded count (slices, catalysts,
 * laser amperage). We offer a discrete ladder instead, because the config UI is
 * built from tier lists rather than free number entry.
 */
function countControl(
  id: string,
  label: string,
  values: number[],
  defaultIndex = 0,
): MachineConfigControl {
  return {
    id,
    label,
    minimumKey: String(values[0]),
    defaultKey: String(values[defaultIndex] ?? values[0]),
    tiers: values.map((value) => ({
      key: String(value),
      label: `${value}`,
      resource: {
        kind: "item" as const,
        id: `factoryflow:machine_config/${slug(id)}_${value}`,
        amount: 1,
        displayName: `${label}: ${value}`,
        tooltip: [label],
        consumed: false,
      },
    })),
  };
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Item pipe casings, in the reference's order: gt.blockcasings11 metas 0-7,
 * which every item pipe machine reads as tier meta + 1 (tin = 1).
 */
const ITEM_PIPE_CONTROL = choiceControl(
  ITEM_PIPE,
  msg("Item Pipe Casing"),
  [
    "Tin",
    "Brass",
    "Electrum",
    "Platinum",
    "Osmium",
    "Quantium",
    "Fluxed Electrum",
    "Black Plutonium",
  ].map((label, meta) => ({
    label,
    icon: meta === 0 ? "gregtech:gt.blockcasings11" : `gregtech:gt.blockcasings11@${meta}`,
    name: `${label} Item Pipe Casing`,
  })),
);

/**
 * Fluid pipe casings. The two machines that read them take gt.blockcasings2
 * metas 12-15 and nothing else: MTEChemicalPlant's addTieredBlock(12, 16)
 * and MTEMultiAutoclave's getFluidTierFromMeta. The scraper also offered PTFE
 * and PBI pipe casings, which neither structure accepts. Keys match the
 * dataset's control, so a saved pick carries straight over.
 */
const FLUID_PIPE_CONTROL = choiceControl(
  PIPE,
  msg("Pipe Casing"),
  ["Bronze", "Steel", "Titanium", "Tungstensteel"].map((label, index) => ({
    label,
    icon: `gregtech:gt.blockcasings2@${12 + index}`,
    name: `${label} Pipe Casing`,
  })),
);

/** The scraper's fluid pipe ladder, including the two rungs no machine takes. */
const SCRAPED_FLUID_PIPE_KEYS = ["bronze", "steel", "titanium", "tungstensteel", "ptfe", "pbi"];

/** A plan saved on PTFE or PBI keeps the best casing the machine really takes. */
function normalizeFluidPipeSettings(settings: Record<string, string>): Record<string, string> {
  const key = settings[PIPE];
  return key === "ptfe" || key === "pbi" ? { ...settings, [PIPE]: "tungstensteel" } : settings;
}

/**
 * A lathe saved on the scraped fluid pipe ladder (GT's tooltip calls its item
 * pipes "Pipe Casing Tier") keeps its parallels: both ladders give 8 a rung,
 * so the saved rung's position picks the matching item pipe casing.
 */
function normalizeLatheSettings(settings: Record<string, string>): Record<string, string> {
  if (settings[ITEM_PIPE] !== undefined) return settings;
  const position = SCRAPED_FLUID_PIPE_KEYS.indexOf(settings[PIPE] ?? "");
  const carried = ITEM_PIPE_CONTROL.tiers[position];
  return carried ? { ...settings, [ITEM_PIPE]: carried.key } : settings;
}

const CONTAINMENT_CONTROL = choiceControl(CONTAINMENT, msg("Containment Block"), [
  "Neutronium",
  "Infinity",
  "Transcendent Metal",
  "SpaceTime",
  "Universum",
]);

const UPGRADE_CHIP_CONTROL = choiceControl(UPGRADE_CHIP, msg("Upgrade Chip"), [
  msg("No Upgrade"),
  "Maceration Upgrade Chip",
]);

/**
 * Industrial Arc Furnace electrodes, from kubatech's ArcFurnaceElectrode.java:
 * (speedModifier, parallelLimit, OCSpeedFactor, euModifier). Speed and the
 * overclock factor are SEPARATE there - every overclock step costs 4x EU/t but
 * divides duration by the electrode's own factor, so a Tungsten electrode's
 * overclocks buy no speed at all. Infinity's parallel limit is unlimited in
 * code (it doubles per completed run); the voltage cap is what really binds.
 */
const ELECTRODES = [
  { name: "Graphite", speed: 1, parallels: 4, oc: 2, power: 1 },
  { name: "Tantalum", speed: 1.2, parallels: 2, oc: 4, power: 1.2 },
  { name: "Molybdenum", speed: 0.9, parallels: 16, oc: 3, power: 0.8 },
  { name: "Tungsten", speed: 1, parallels: 128, oc: 1, power: 0.75 },
  { name: "Tungstensteel", speed: 0.8, parallels: 256, oc: 1, power: 0.5 },
  { name: "Graphene", speed: 2.5, parallels: 16, oc: 2, power: 1 },
  { name: "YBCO", speed: 1.2, parallels: 8, oc: 6, power: 1 },
  { name: "Netherite", speed: 2.2, parallels: 64, oc: 1.5, power: 1.25 },
  { name: "Tritanium", speed: 3, parallels: 48, oc: 2, power: 1.1 },
  { name: "Infinity", speed: 4.2, parallels: Number.POSITIVE_INFINITY, oc: 1, power: 1 },
  { name: "Hypogen", speed: 6.5, parallels: 256, oc: 1, power: 1.3 },
  { name: "Neutronium Nanite", speed: 5, parallels: 256, oc: 2, power: 2 },
  { name: "Transcendent Nanite", speed: 7.5, parallels: 512, oc: 4, power: 1.5 },
  { name: "Universium Nanite", speed: 10, parallels: 1024, oc: 8, power: 1 },
];

const SAWBLADES = [
  { name: "Tungsten Titanium Carbide", speed: 2.5, power: 0.9, parallels: 2 },
  { name: "Mysterious Crystal", speed: 3, power: 0.8, parallels: 3 },
  { name: "Neutronium", speed: 3.5, power: 0.7, parallels: 4 },
  { name: "Transcendent Metal", speed: 4.5, power: 0.6, parallels: 6 },
];

const ELECTROMAGNETS = [
  { name: "Iron Electromagnet", speed: 1.1, power: 0.8, parallels: 8 },
  { name: "Steel Electromagnet", speed: 1.25, power: 0.75, parallels: 24 },
  { name: "Neodymium Electromagnet", speed: 1.5, power: 0.7, parallels: 48 },
  { name: "Samarium Electromagnet", speed: 2, power: 0.6, parallels: 96 },
  { name: "Tengam Electromagnet", speed: 2.5, power: 0.5, parallels: 256 },
];

/** Reads a lookup row, clamped so an out-of-range selection cannot crash. */
function row<T>(table: T[], index: number): T {
  return table[Math.min(Math.max(0, index), table.length - 1)];
}

const ELECTRODE_CONTROL = choiceControl(
  ELECTRODE,
  msg("Electrode"),
  ELECTRODES.map((entry) => entry.name),
);
const SAWBLADE_CONTROL = choiceControl(
  SAWBLADE,
  msg("Sawblade"),
  SAWBLADES.map((entry) => entry.name),
);
const ELECTROMAGNET_CONTROL = choiceControl(
  ELECTROMAGNET,
  msg("Electromagnet"),
  ELECTROMAGNETS.map((entry) => entry.name),
);
const COOLANT_CONTROL = choiceControl("fridgeCoolant", msg("Coolant"), [
  msg("No Coolant"),
  "Molten SpaceTime",
  "Spatially Enlarged Fluid",
  "Molten Eternity",
]);
const PLASMA_MIXER_PARALLEL_CONTROL = countControl(
  "plasmaMixerParallels",
  msg("Parallels"),
  [1, 2, 4, 8, 16, 32, 64, 128, 256],
);
/** Fluid Shaper width expansions, 0 through the structure's 6 maximum. */
const WIDTH_EXPANSION = "widthExpansion";
const WIDTH_EXPANSION_CONTROL = countControl(WIDTH_EXPANSION, msg("Width Expansion"), [
  0, 1, 2, 3, 4, 5, 6,
]);
/**
 * The Dangote Distillus's height in layers, 3 through 12 (the STRUCTURE_HEIGHT channel's range). Only distillery
 * mode reads it; the full 12 is the default, which is what the table assumed before it was a setting.
 */
const DISTILLUS_HEIGHT = "distillusHeight";
const DISTILLUS_HEIGHT_CONTROL = countControl(
  DISTILLUS_HEIGHT,
  msg("Height"),
  [3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  9,
);
/**
 * The Mega Distillation Tower's Tower Height: its middle slices, 1 through 5, as its tooltip and the hologram count
 * them (the top slice is extra). Only distillery mode reads it; the full 5 is the default.
 */
const MEGA_DT_HEIGHT = "megaDtHeight";
const MEGA_DT_HEIGHT_CONTROL = countControl(MEGA_DT_HEIGHT, msg("Tower Height"), [1, 2, 3, 4, 5], 4);
const LATEX_SINGULARITY = "latexSingularity";
const LATEX_SINGULARITY_CONTROL = choiceControl(LATEX_SINGULARITY, msg("Controller Slot"), [
  msg("Empty"),
  "Elastic Singularity",
]);
/**
 * The fourteen heating coils and the heat each one gives the machine, for
 * machines whose coil the dataset does not offer as a knob. Keys match the
 * dataset's own coil control so a saved `coilTier` carries straight over.
 */
const HEATING_COIL_TIERS: Array<[key: string, label: string, heat: number, block: string]> = [
  ["cupronickel", "Cupronickel", 1801, "gregtech:gt.blockcasings5"],
  ["kanthal", "Kanthal", 2701, "gregtech:gt.blockcasings5@1"],
  ["nichrome", "Nichrome", 3601, "gregtech:gt.blockcasings5@2"],
  ["tpv", "TPV-Alloy", 4501, "gregtech:gt.blockcasings5@3"],
  ["hss_g", "HSS-G", 5401, "gregtech:gt.blockcasings5@4"],
  ["hss_s", "HSS-S", 6301, "gregtech:gt.blockcasings5@9"],
  ["naquadah", "Naquadah", 7201, "gregtech:gt.blockcasings5@5"],
  ["naquadah_alloy", "Naquadah Alloy", 8101, "gregtech:gt.blockcasings5@6"],
  ["trinium", "Trinium", 9001, "gregtech:gt.blockcasings5@10"],
  ["electrum_flux", "Electrum Flux", 9901, "gregtech:gt.blockcasings5@7"],
  ["awakened_draconium", "Awakened Draconium", 10801, "gregtech:gt.blockcasings5@8"],
  ["infinity", "Infinity", 11701, "gregtech:gt.blockcasings5@11"],
  ["hypogen", "Hypogen", 12601, "gregtech:gt.blockcasings5@12"],
  ["eternal", "Eternal", 13501, "gregtech:gt.blockcasings5@13"],
];

/**
 * GT's solenoid superconductor coils (`gt.blockcasings.cyclotron_coils`).
 * `BlockCyclotronCoils` registers metas 0-10 as MV through UMV and its
 * `getVoltageTier(meta)` is `meta + 2`, so the rung's position is the solenoid's
 * voltage tier minus 2 - which is what the parallels formulas below read as
 * `tier(SOLENOID) + 2`. Keys and blocks match the dataset's own scraped control
 * (the Large Fluid Extractor's), so a plan saved on one machine's knob carries
 * straight to the other's.
 */
const SOLENOID_CONTROL = choiceControl(
  SOLENOID,
  msg("Solenoid"),
  GT_TIER_NAMES.slice(2, 13).map((tier, meta) => ({
    label: tier,
    icon:
      meta === 0
        ? "gregtech:gt.blockcasings.cyclotron_coils"
        : `gregtech:gt.blockcasings.cyclotron_coils@${meta}`,
    name: `${tier} Solenoid Superconductor Coil`,
  })),
);

const HEATING_COIL_CONTROL: MachineConfigControl = {
  id: "heatingCoil",
  label: msg("Heating Coil"),
  minimumKey: "cupronickel",
  defaultKey: "cupronickel",
  tiers: HEATING_COIL_TIERS.map(([key, label, heat, block]) => ({
    key,
    label,
    heat,
    resource: {
      kind: "item" as const,
      id: block,
      amount: 1,
      displayName: `${label} Coil Block`,
      tooltip: [msg("Heating coil tier"), `Heat capacity: ${heat} K`],
      consumed: false,
    },
  })),
};

/**
 * GT's own tiered glass (`GTStructureUtility.chainAllGlasses`), for the GT and
 * GT++ multiblocks whose structure gates the energy hatches on it. `GlassTier`
 * registers HV (3) through UXV (13), so the knob's index plus 3 is the voltage
 * tier the glass is rated for. GT Not Leisure and Twist Space machines keep
 * their own glass ids: shipped plans store those keys.
 */
const GT_GLASS = "glassTier";
const GT_GLASS_CONTROL = choiceControl(
  GT_GLASS,
  msg("Glass"),
  ["HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV"].map((tier) => `${tier} Glass`),
  // Assume the glass matches the hatches, as the entry's note states: a plan
  // saved before this knob existed must not wake up refusing its own recipe.
  10,
);
const gtGlassTier = (c: MachineContext) => c.tier(GT_GLASS) + 3;

/**
 * The Naquadah Fuel Refinery's four field restriction coils
 * (MTENaquadahFuelRefinery / GoodGenerator's FRF_Coil_1..4). Each recipe's
 * special value is its minimum coil tier (1-based), which
 * `minimumFromSpecialValue` turns into the control's per-recipe floor -
 * below it the machine refuses the recipe outright in game.
 */
const FIELD_COIL = "fieldRestrictionCoil";
const FIELD_COIL_TIERS: Array<[key: string, label: string, block: string]> = [
  ["t1", "Field Restriction Coil", "goodgenerator:frf_coil_1"],
  ["t2", "Advanced Field Restriction Coil", "goodgenerator:frf_coil_2"],
  ["t3", "Ultimate Field Restriction Coil", "goodgenerator:frf_coil_3"],
  ["t4", "Temporal Field Restriction Coil", "goodgenerator:frf_coil_4"],
];
const FIELD_COIL_CONTROL: MachineConfigControl = {
  id: FIELD_COIL,
  // "Field Coil", not the full block name: the config panel's knob labels sit
  // in a half-card column and three words wrap.
  label: msg("Field Coil"),
  minimumKey: "t1",
  defaultKey: "t1",
  minimumFromSpecialValue: true,
  tiers: FIELD_COIL_TIERS.map(([key, label, block], index) => ({
    key,
    label: `T${index + 1} ${label}`,
    resource: {
      kind: "item" as const,
      id: block,
      amount: 1,
      displayName: label,
      tooltip: [
        `Field restriction coil tier ${index + 1}`,
        `Parallels: ${4 * (index + 1)}`,
        msg("One perfect overclock per tier above the recipe's minimum"),
      ],
      consumed: false,
    },
  })),
};

/**
 * The dataset's own coke oven knobs. Slice options are keyed "slice-1"
 * upward; `value` reads the trailing number as the slice count.
 */
const COKE_CASING = "cokeOvenCasing";
const COKE_SLICES = "cokeOvenSlices";

const SPIN_MODE = "spinmatronMode";
const TURBINE_TIER = "sumTurbineTier";
const SPIN_FUEL = "spinmatronFuel";
const SPIN_MODE_CONTROL = choiceControl(SPIN_MODE, msg("Mode"), [msg("Standard"), msg("Light"), msg("Heavy")]);
const SPIN_FUEL_CONTROL = choiceControl(SPIN_FUEL, msg("Fuel"), [
  "Kerosene",
  "Biocatalysed Propulsion Fluid",
]);
const TURBINE_TIER_CONTROL = countControl(
  TURBINE_TIER,
  msg("Sum Turbine Tier"),
  [1, 2, 3, 4, 6, 8, 12, 16, 24, 32],
);

/**
 * Bronze or steel build, for the steam multiblocks. The dataset scrapes a
 * control with this same id (and its own x0.5 duration effect) off the
 * "High-Pressure Doubles Speed and Steam Usage" tooltip line; declaring the
 * control here replaces that copy, so the scraped effect can never stack on
 * the table's coefficients. Keys and icon ids match the dataset's, so a saved
 * selection carries over unchanged.
 */
const STEAM_PRESSURE_CONTROL: MachineConfigControl = {
  id: STEAM_PRESSURE,
  label: msg("Pressure"),
  minimumKey: "normal",
  defaultKey: "normal",
  tiers: [
    {
      key: "normal",
      label: msg("Normal Pressure"),
      resource: {
        kind: "item",
        id: "factoryflow:machine_config/steam_pressure_normal",
        amount: 1,
        displayName: msg("Normal Pressure"),
        tooltip: [msg("Bronze build"), msg("Runs at 62.5% of the recipe's speed")],
      },
    },
    {
      key: "high",
      label: msg("High Pressure"),
      resource: {
        kind: "item",
        id: "factoryflow:machine_config/steam_pressure_high",
        amount: 1,
        displayName: msg("High Pressure"),
        tooltip: [msg("Steel build"), msg("Twice the speed and twice the steam of bronze")],
      },
    },
  ],
};

/**
 * The eight bronze/steel steam multiblocks, transcribed from MTESteamMacerator
 * and its siblings in gregtech.common.tileentities.machines.multi.steam. One
 * ProcessingLogic serves all of them: no overclocking, 8 fixed parallels, and
 * `OverclockCalculator.ofNoOverclock(recipe).setEUtDiscount(1.25 * tierMachine)
 * .setDurationModifier(1.6 / tierMachine)` where tierMachine is 1 for a bronze
 * build and 2 for high pressure. As throughput that is 0.625x basic and 1.25x
 * high pressure. EU stays zeroed on these cards (they burn steam); `power` is
 * the EU discount getNodeSteamReport bills litres from. getTierRecipes() is 1:
 * nothing above LV runs (GT++'s setProcessingLogicPower, no tier skips).
 */
const STEAM_MULTIBLOCK: MachineBehaviour = {
  overclock: OVERCLOCK.none(),
  parallels: 8,
  speed: (c) => 0.625 * (c.tier(STEAM_PRESSURE) + 1),
  power: (c) => 1.25 * (c.tier(STEAM_PRESSURE) + 1),
  recipeGate: (c) => steamVoltageGate(c, 1),
  controls: [STEAM_PRESSURE_CONTROL],
  // The Steam Blender's handler inherited the mixer map's scraped pipe knob.
  // Its pipes are bronze or steel with the rest of the build: the pressure.
  hidesControls: [PIPE],
};

/**
 * GT++'s setProcessingLogicPower for every steam multiblock: V[getTierRecipes()]
 * with no tier skips, so a recipe drawing more than that voltage never starts.
 */
function steamVoltageGate(c: MachineContext, tierRecipes: number): RecipeGateMessage | undefined {
  return (c.recipeEuT ?? 0) > GT_V[tierRecipes]
    ? { key: msg("This steam build runs recipes up to {tier}."), vars: { tier: GT_TIER_NAMES[tierRecipes] } }
    : undefined;
}

/** GTNL's recipeOcCount, the "Overclocking count" in the controller GUI. */
const GTNL_STEAM_OC = "gtnlSteamOverclocks";
const GTNL_STEAM_OC_CONTROL = countControl(GTNL_STEAM_OC, msg("Overclocking count"), [0, 1, 2, 3, 4]);
/** A GTNL machine's own optional controller-slot item. */
const GTNL_CONTROLLER_ITEM = "gtnlControllerItem";

/**
 * GTNL's tierMachine: checkMachineTier reads bronze (1) or steel (2) casings.
 * Same id and keys as STEAM_PRESSURE_CONTROL, but GTNL machines have their
 * own speed per build, so the tooltip names the build only.
 */
const GTNL_STEAM_BUILD_CONTROL: MachineConfigControl = {
  ...STEAM_PRESSURE_CONTROL,
  tiers: STEAM_PRESSURE_CONTROL.tiers.map((tier, index) => ({
    ...tier,
    resource: { ...tier.resource!, tooltip: [index === 0 ? msg("Bronze build") : msg("Steel build")] },
  })),
};

interface GtnlSteamSpec {
  /** getMaxParallelRecipes(), by tierMachine (1 bronze, 2 steel; -1 when the class never reads it). */
  parallels: (tierMachine: number, c: MachineContext) => number;
  /** getEUtDiscount(), given the base 4^oc. */
  eu: (base: number, tierMachine: number, c: MachineContext) => number;
  /** getDurationModifier(), given the base 1 / 2^oc. */
  duration: (base: number, tierMachine: number, c: MachineContext) => number;
  /** getTierRecipes(): the index into V the logic is powered at. */
  tierRecipes: (tierMachine: number, c: MachineContext) => number;
  /** Whether checkMachineTier sets tierMachine, i.e. a bronze/steel knob exists. */
  tiered?: boolean;
  /** clampRecipeOcCount's ceiling when a class lowers it from 4. */
  maxOverclocks?: number;
  controls?: MachineConfigControl[];
  /** A gate checked before the voltage cap. */
  gate?: (c: MachineContext) => string | RecipeGateMessage | undefined;
  note?: string;
}

/** A GTNL steam multiblock on SteamMultiMachineBase's ProcessingLogic (`gtnl-steam.ts`). */
function gtnlSteam(spec: GtnlSteamSpec): MachineBehaviour {
  const tiered = spec.tiered !== false;
  const machineTier = (c: MachineContext) => (tiered ? c.tier(STEAM_PRESSURE) + 1 : -1);
  const maxOverclocks = spec.maxOverclocks ?? 4;
  const oc = (c: MachineContext) => Math.min(maxOverclocks, gtnlSteamOcCount(c.value(GTNL_STEAM_OC)));
  const ocControl = maxOverclocks === 4
    ? GTNL_STEAM_OC_CONTROL
    : countControl(GTNL_STEAM_OC, msg("Overclocking count"), Array.from({ length: maxOverclocks + 1 }, (_, i) => i));
  return {
    overclock: OVERCLOCK.none(),
    parallels: (c) => spec.parallels(machineTier(c), c),
    durationModifier: (c) => spec.duration(gtnlSteamBaseDurationModifier(oc(c)), machineTier(c), c),
    power: (c) => spec.eu(gtnlSteamBaseEuDiscount(oc(c)), machineTier(c), c),
    recipeGate: (c) => spec.gate?.(c) ?? steamVoltageGate(c, spec.tierRecipes(machineTier(c), c)),
    quantiseDuration: (duration, c) =>
      gtnlSteamTicks(duration, {
        parallels: spec.parallels(machineTier(c), c),
        voltage: GT_V[spec.tierRecipes(machineTier(c), c)],
        recipeEuT: c.recipeEuT ?? 0,
      }),
    controls: [...(tiered ? [GTNL_STEAM_BUILD_CONTROL] : []), ocControl, ...(spec.controls ?? [])],
    ...(spec.note ? { note: spec.note } : {}),
  };
}

/**
 * The common Large Steam shape: `bronze`/`steel` parallels,
 * `super.getEUtDiscount() * eu * tierMachine`,
 * `super.getDurationModifier() / divisor / tierMachine`, and getTierRecipes()
 * per build.
 */
function largeSteam(
  bronze: number,
  steel: number,
  eu: number,
  divisor: number,
  tierRecipes: [number, number],
  extra: Partial<GtnlSteamSpec> = {},
): MachineBehaviour {
  return gtnlSteam({
    parallels: (m) => (m === 2 ? steel : bronze),
    eu: (base, m) => base * eu * m,
    duration: (base, m) => base / divisor / m,
    tierRecipes: (m) => tierRecipes[m === 2 ? 1 : 0],
    ...extra,
  });
}

/**
 * GTNL's Parallel Controller hatch (at most one): mParallelTier is its tier,
 * LV 1 to MAX 14, 0 without one. Its parallels default to maxParallelAt(tier);
 * the GUI can lower them, which the planner does not model.
 */
const GTNL_PARALLEL_CONTROLLER = "gtnlParallelController";
const GTNL_PARALLEL_CONTROLLER_CONTROL = choiceControl(GTNL_PARALLEL_CONTROLLER, msg("Parallel controller"), [
  msg("None"), "LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX",
]);
const gtnlParallelTier = (c: MachineContext) => c.tier(GTNL_PARALLEL_CONTROLLER);
/** ParallelControllerHatch.maxParallelAt. */
const gtnlHatchParallels = (tier: number) => (tier <= 1 ? 1 : 2 ** (2 * (tier - 2)));
/** The Wireless Upgrade Chip (wirelessUpgrade), right-clicked into the controller. */
const GTNL_WIRELESS_CHIP = "gtnlWirelessChip";
const GTNL_WIRELESS_CHIP_CONTROL = choiceControl(GTNL_WIRELESS_CHIP, msg("Wireless chip"), [msg("None"), "Wireless Upgrade Chip"]);
/** chainAllGlasses: the glass's voltage tier, borosilicate (HV, 3) up. */
const GTNL_GLASS = "gtnlGlassTier";
const GTNL_GLASS_CONTROL = choiceControl(
  GTNL_GLASS,
  msg("Glass"),
  ["HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV"].map((tier) => `${tier} Glass`),
);
const gtnlGlassTier = (c: MachineContext) => c.tier(GTNL_GLASS) + 3;

/**
 * WirelessEnergyMultiMachineBase with energy hatches: getMaxInputEu() at one
 * amp with amperage overclocks, unlimited tier skips, normal overclocks,
 * (chip ? 0.4 : 0.6) - tier / 50 EU, 1 / (chip ? 10 : 5) x 0.75^tier duration,
 * and the controller's parallels x 16 (8 without one). `coilDuration` and
 * `coilBoth` are a subclass's per-coil-tier factor on duration, or on both.
 */
function gtnlWireless(coil: { duration?: number; both?: number } = {}, extra: Partial<MachineBehaviour> = {}): MachineBehaviour {
  const chip = (c: MachineContext) => c.tier(GTNL_WIRELESS_CHIP) === 1;
  const durationFactor = coil.both ?? coil.duration;
  return {
    overclock: OVERCLOCK.normal(),
    unlimitedTierSkip: true,
    fullPowerPool: true,
    parallelsPayFullEu: true,
    parallels: (c) => (gtnlParallelTier(c) === 0 ? 8 : gtnlHatchParallels(gtnlParallelTier(c)) * 16),
    power: (c) => {
      const base = (chip(c) ? 0.4 : 0.6) - gtnlParallelTier(c) / 50.0;
      return coil.both ? base * Math.pow(coil.both, c.tier(COIL)) : base;
    },
    durationModifier: (c) => {
      const base = (1.0 / (chip(c) ? 10.0 : 5.0)) * Math.pow(0.75, gtnlParallelTier(c));
      return durationFactor ? base * Math.pow(durationFactor, c.tier(COIL)) : base;
    },
    controls: [
      GTNL_PARALLEL_CONTROLLER_CONTROL,
      GTNL_WIRELESS_CHIP_CONTROL,
      ...(durationFactor ? [HEATING_COIL_CONTROL] : []),
    ],
    hidesControls: ["machineParallel", "voltageParallel"],
    note: msg("On energy hatches. Wireless mode (the chip and no energy hatches) runs perfect overclocks on wireless EU and is not shown."),
    ...extra,
  };
}

/** TST_SwelegfyrBlastFurnace's mode (isPassiveMode) and heat (mHeatingCapacity). */
const SWELEGFYR_MODE = "swelegfyrMode";
const SWELEGFYR_MODE_CONTROL = choiceControl(SWELEGFYR_MODE, msg("Mode"), [msg("Normal"), msg("Passive")]);
const SWELEGFYR_HEAT = "swelegfyrHeat";
const SWELEGFYR_HEAT_CONTROL = choiceControl(SWELEGFYR_HEAT, msg("Heat"), [msg("Coils"), msg("Maximum")]);
/** The coils' heat, or maxHeatingCapacity: floor(coilHeat^1.08 / 100) x 100 + 1. */
function swelegfyrHeat(coilHeat: number, settings: Record<string, string>): number {
  return settings[SWELEGFYR_HEAT] === "maximum" ? Math.floor(Math.pow(coilHeat, 1.08) / 100) * 100 + 1 : coilHeat;
}

/** GT Not Leisure's Chemical Plant, which shares GT++'s name but runs the LCR map. */
const isGtnlChemicalPlant = (c: MachineContext) => c.recipeMap === "Large Chemical Reactor";

/** GTMMultiMachineBase's parallels: the controller's (none: 8). */
const gtnlGtmParallels = (c: MachineContext) =>
  gtnlParallelTier(c) === 0 ? 8 : gtnlHatchParallels(gtnlParallelTier(c));

/**
 * SteamInfernalCokeOven's speedup: +0.05 every 100 running ticks while under
 * 10, never reset, so a warmed oven sits at the value the double lands on.
 */
const INFERNAL_SPEEDUP = "infernalCokeOvenSpeedup";
const INFERNAL_FULL_SPEEDUP = (() => {
  let speedup = 1;
  while (speedup < 10) speedup += 0.05;
  return speedup;
})();

/** checkMachine accepts any pipe height >= 4; it never imposes a top rung. */
const NEUTRON_PIPE_CONTROL: MachineConfigControl = {
  ...countControl("speedingPipeCasing", msg("Pipe height"), [4]),
  numeric: { min: 4 },
};

/**
 * Keyed by the machine name our dataset uses. `aliases` cover the reference's
 * name where it differs, plus any handler name the dataset also emits.
 */
/*
 * Twist Space Technology 0.8.0 (addon set "tst"), transcribed from the mod's
 * own source (github.com/Nxer/Twist-Space-Technology-Mod, tag 0.8.0) with the
 * defaults its Config.java ships. Most machines extend GTCM_MultiMachineBase,
 * whose ProcessingLogic takes four knobs: getSpeedBonus() multiplies DURATION
 * (so `speed` here is its inverse), getEuModifier() is `power`,
 * getMaxParallelRecipes() is `parallels`, and isEnablePerfectOverclock()
 * picks (4,4) over (2,4) overclocks. Machines whose logic those knobs cannot
 * carry (generators, wireless-only machines, execution cores, output
 * multipliers, essentia) are left out on purpose and stay "Unchecked".
 */

/**
 * GTUtility.getTierExtended: the lowest tier whose voltage covers `euT`
 * (TST's getTotalPowerTier() reads it off getMaxInputEu()), not capped at MAX.
 */
export function tstPowerTierCovering(euT: number): number {
  if (!(euT > 8)) return 0;
  return Math.floor((Math.ceil(Math.log2(euT)) - 2) / 2);
}

/** TSTUtils.calculateVoltageTier cast to int: the highest tier whose voltage fits inside `euT`. */
export function tstPowerTierWithin(euT: number): number {
  if (!(euT > 0)) return 0;
  return Math.max(0, Math.floor((Math.log2(euT) - 3) / 2));
}

/** getTotalPowerTier() of the node's hatches; the summed-voltage tier when no total is known. */
const tstTotalPowerTier = (c: MachineContext) =>
  c.totalPowerEuT !== undefined ? tstPowerTierCovering(c.totalPowerEuT) : c.voltageTier;
/** The same total rounded down, as the Thermal Energy Devourer reads it. */
const tstTotalPowerTierWithin = (c: MachineContext) =>
  c.totalPowerEuT !== undefined ? tstPowerTierWithin(c.totalPowerEuT) : c.voltageTier;

/** Java's Integer.MAX_VALUE parallels: power and inputs are the only limit. */
const TST_UNLIMITED_PARALLELS = 2147483647;

/** Heat of a coil by its tier (HeatingCoilLevel: 1801 K for cupronickel, +900 K a tier). */
const coilHeat = (c: MachineContext) => 1801 + 900 * c.tier(COIL);

/** GlassTier: the voltage tier the glass is rated for, borosilicate (HV, 3) to UMV (12). */
const TST_GLASS = "tstGlassTier";
const TST_GLASS_NAMES = ["HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV"];
const TST_GLASS_CONTROL = choiceControl(
  TST_GLASS,
  msg("Glass"),
  TST_GLASS_NAMES.map((tier) => `${tier} Glass`),
  TST_GLASS_NAMES.length - 1,
);
const tstGlassTier = (c: MachineContext) => c.tier(TST_GLASS) + 3;

/**
 * The field generator tier SpaceScaler and CrystallineInfinitier share: TecTech
 * casing 6 is 1, casing 14 is 2, Stabilisation Field Generator meta m is m + 3.
 */
const TST_FIELD_TIER = "tstFieldTier";
const TST_FIELD_TIER_CONTROL = countControl(TST_FIELD_TIER, msg("Field Tier"), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

/** "Recipe tier at most the glass tier, unless the glass is UMV." */
const tstGlassGate = (c: MachineContext) =>
  tstGlassTier(c) < 12 && (c.recipeVoltageTier ?? 0) > tstGlassTier(c)
    ? t("This recipe needs glass of at least its own voltage tier.")
    : undefined;

const HOLY_SEPARATOR_PIECES = "holySeparatorPieces";
const MAGNETIC_DOMAIN_RINGS = "magneticDomainRings";
const MIRACLE_TOP_RINGS = "miracleTopRings";
const MOLECULE_DECONSTRUCTOR_PIECES = "moleculeDeconstructorPieces";
const SILKSONG_PIECES = "silksongPieces";
const PHOTON_UPGRADES = "photonUpgradeCasings";
/** Photon Controller Upgrade casings, LV to MAX: each one's speed increment (Config.java). */
const PHOTON_UPGRADE_INCREMENTS = [100, 200, 300, 400, 500, 1000, 2000, 4000, 7000, 10000, 14000, 19000, 25000, 32000];
const PHOTON_UPGRADE_TIERS = ["LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX"];
const ASSEMBLY_MATRIX_NANITES = "assemblyMatrixNanites";
/** [label, duration multiplier, gold?] for TST_IntegratedAssemblyMatrix's nanite bus. */
const ASSEMBLY_MATRIX_NANITE_OPTIONS: Array<[string, number, boolean]> = [
  // speedBonus 1.5 with no nanites; silver 1 + 0.5 x (256 - n) / 256; gold 0.5 + (1024 - n) / 1024.
  [msg("No Nanites"), 1.5, false],
  ["64 Silver Nanites", 1 + (0.5 * (256 - 64)) / 256, false],
  ["128 Silver Nanites", 1 + (0.5 * (256 - 128)) / 256, false],
  ["256 Silver Nanites", 1, false],
  ["256 Gold Nanites", 0.5 + (1024 - 256) / 1024, true],
  ["512 Gold Nanites", 0.5 + (1024 - 512) / 1024, true],
  ["1024 Gold Nanites", 0.5, true],
];
const MANUFACTURING_CORE = "manufacturingCenterCore";
const FRAGMENTIZER_BLOCK = "fragmentizerContainment";
const SOLAR_FACTORY_CASING = "solarFactoryCasing";
const MSTF_FIELD_TIER = "spaceTimeFieldTier";
const DEVOURER_MODE = "thermalDevourerMode";
const GENESIS_PARALLEL = "genesisParallel";
const DRYING_FURNACE_PIECES = "dryingFurnacePieces";
const SPACETIME_FUSION_COIL = "spacetimeFusionCoil";
const SPACETIME_COOLING = "spacetimeCooling";
const SPACETIME_MATRIX = "spacetimeEnergyMatrix";
const TENTACLE_CASING = "tentacleComponentCasing";

const MACHINES: Record<string, MachineBehaviour> = {
  // -- Heat: the machines that overclock on coil heat -----------------------
  // Heat formulas below are transcribed from each machine's setMachineHeat
  // call in GT5-Unofficial, not from the reference, which models none of the
  // per-machine differences.
  "Blast Furnace": {
    overclock: HEAT_OVERCLOCK,
    heat: { voltageBonus: true },
    aliases: ["Electric Blast Furnace"],
  },
  "Mega Blast Furnace": {
    overclock: HEAT_OVERCLOCK,
    heat: { voltageBonus: true },
    parallels: 256,
    fullPowerPool: true,
    unlimitedTierSkip: true,
    aliases: ["Mega Electric Blast Furnace"],
  },
  Volcanus: {
    overclock: HEAT_OVERCLOCK,
    // MTEAdvEBF reads its coils raw: no voltage bonus.
    speed: 2.2,
    power: 0.9,
    parallels: 8,
    note: msg("Blazing pyrotheum is not counted."),
  },
  "Exothermic Hearth": {
    overclock: HEAT_OVERCLOCK,
    heat: { voltageBonus: true },
    // The parallel modifier ramps from 256 to 512 over continuous running
    // (faster with pyrotheum, but it gets there regardless), so steady state
    // is the doubled figure.
    parallels: 512,
    note: msg("Assumes fully ramped up; pyrotheum only speeds the ramp."),
  },

  // -- Perfect overclockers -------------------------------------------------
  // MTELargeChemicalReactor reads its coil only as a structure check (exactly
  // one, all the same tier); no speed, EU or heat hangs on the tier, so the
  // dataset's coil knob is hidden rather than shown changing nothing.
  "Large Chemical Reactor": { overclock: OVERCLOCK.perfect(), hidesControls: ["heatingCoil"] },
  "Mega Chemical Reactor": {
    overclock: OVERCLOCK.perfect(),
    parallels: 256,
    // MTEMegaChemicalReactor keeps the base hatch amps but its processing
    // logic sets unlimited tier skips.
    unlimitedTierSkip: true,
    hidesControls: ["heatingCoil"],
  },
  "Circuit Assembly Line": { overclock: OVERCLOCK.perfect() },
  Digester: { overclock: OVERCLOCK.perfect() },
  "Elemental Duplicator": {
    overclock: OVERCLOCK.perfect(),
    speed: 2,
    parallels: (c) => 8 * c.voltageTier,
  },
  "IsaMill Grinding Machine": { overclock: OVERCLOCK.perfect() },
  "Flotation Cell Regulator": { overclock: OVERCLOCK.perfect() },

  // -- Coil-driven, no heat mechanic ---------------------------------------
  // GT++'s ExxonMobil Chemical Plant runs the "Chemical Plant" map. GT Not
  // Leisure's own Chemical Plant shares the name and runs the Large Chemical
  // Reactor map: perfect overclocks, 0.8 x 0.95^coil EU, 1/1.67 x 0.95^coil
  // duration, its controller's parallels up to 1024 (8 without one). `speed`
  // is GT++'s, the number the reference fixture checks.
  "Chemical Plant": {
    overclock: (c) => (isGtnlChemicalPlant(c) ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    aliases: ["ExxonMobil Chemical Plant"],
    speed: (c) => c.tier(COIL) * 0.5 + 0.5,
    durationModifier: (c) =>
      isGtnlChemicalPlant(c) ? (1 / 1.67) * Math.pow(0.95, c.tier(COIL)) : 1 / (c.tier(COIL) * 0.5 + 0.5),
    power: (c) => (isGtnlChemicalPlant(c) ? 0.8 * Math.pow(0.95, c.tier(COIL)) : 1),
    parallelsPayFullEu: true,
    parallels: (c) =>
      isGtnlChemicalPlant(c)
        ? Math.min(gtnlParallelTier(c) === 0 ? 8 : gtnlHatchParallels(gtnlParallelTier(c)), 1024)
        : (c.tier(PIPE) + 1) * 2,
    // The 2.9 tooltip ("0% Speed +50% per Heating Coil Tier") gives the
    // pipeline no coil control, so the table carries it.
    controls: [FLUID_PIPE_CONTROL, HEATING_COIL_CONTROL],
    controlsFor: (recipe) =>
      (recipe.source?.recipeMap ?? recipe.machineType) === "Large Chemical Reactor"
        ? [GTNL_PARALLEL_CONTROLLER_CONTROL, HEATING_COIL_CONTROL]
        : [FLUID_PIPE_CONTROL, HEATING_COIL_CONTROL],
    normalizeConfig: normalizeFluidPipeSettings,
  },
  "Pyrolyse Oven": { overclock: OVERCLOCK.normal(), speed: (c) => (c.tier(COIL) + 1) * 0.5 },
  "Oil Cracker": {
    overclock: OVERCLOCK.normal(),
    aliases: ["Oil Cracking Unit"],
    power: (c) => 1 - Math.min(0.5, (c.tier(COIL) + 1) * 0.1),
  },
  "Mega Oil Cracker": {
    overclock: OVERCLOCK.normal(),
    parallels: 256,
    fullPowerPool: true,
    unlimitedTierSkip: true,
    // Unlike the small cracker's additive, capped discount, the mega compounds
    // 10% per coil tier with no cap: MTEMegaOilCracker.getEuModifier.
    power: (c) => Math.pow(0.9, c.tier(COIL) + 1),
  },
  Zyngen: {
    // MTEIndustrialAlloySmelter: mLevel = coil tier + 1 (cupronickel = 1); the
    // reference is one coil tier low on both formulas. Its coils also buy heat
    // overclocks, one perfect step per 900 K with no EU discount, which the
    // reference omits.
    overclock: HEAT_OVERCLOCK,
    heat: { coilHeatMultiplier: 2, discount: false },
    speed: (c) => 1 + (c.tier(COIL) + 1) * 0.05,
    parallels: (c) => c.voltageTier * (c.tier(COIL) + 1),
  },
  "Multi Smelter": {
    // MTEMultiFurnace: mLevel = 4 << (coil ordinal - 1), so parallels double
    // per coil tier from 8 on Cupronickel, and the structure needs a coil to
    // form at all. Every operation is its own fixed 4 EU/t, 128 tick smelt
    // (RECIPE_EUT / RECIPE_DURATION), never the vanilla smelt the dataset
    // exports; the coil knob rides the table because the 2.9 tooltip scraped
    // none (issue #9).
    overclock: OVERCLOCK.normal(),
    parallels: (c) => 8 * Math.pow(2, c.tier(COIL)),
    runsGtFurnaceRecipe: true,
    controls: [HEATING_COIL_CONTROL],
  },
  "Mega Alloy Blast Smelter": {
    overclock: OVERCLOCK.normal(),
    parallels: 256,
    fullPowerPool: true,
    unlimitedTierSkip: true,
    // MTEMegaAlloyBlastSmelter: duration x (1 - 5% per coil tier above TPV),
    // stated here as throughput; and a compounding 5% EU discount per coil
    // tier above the RECIPE's own voltage tier, never a penalty.
    speed: (c) => 1 / (1 - 0.05 * Math.max(0, c.tier(COIL) - 3)),
    power: (c) =>
      Math.pow(0.95, Math.max(0, c.tier(COIL) + 1 - (c.recipeVoltageTier ?? c.voltageTier))),
    note: msg("Assumes a matching glass tier."),
  },
  "Large Fluid Extractor": {
    // MTELargeFluidExtractor: getSpeedBonus() is 1/(1.5 + 0.1 x coil tier),
    // getEUMultiplier() 0.8 x 0.9^coil tier, getMaxParallelRecipes() 8 per
    // solenoid voltage tier. The 2.9 tooltip scraped the solenoid and neither
    // the coil nor the glass, so the table carries both (issue #7).
    overclock: OVERCLOCK.normal(),
    speed: (c) => 1.5 + c.tier(COIL) * 0.1,
    power: (c) => 0.8 * Math.pow(0.9, c.tier(COIL)),
    parallels: (c) => (c.tier(SOLENOID) + 2) * 8,
    controls: [HEATING_COIL_CONTROL, GT_GLASS_CONTROL],
    // checkMachine: an energy hatch above the glass leaves the structure unformed.
    recipeGate: (c) =>
      (c.hatchTier ?? c.voltageTier) > gtGlassTier(c)
        ? t("The energy hatches need glass of at least their own voltage tier.")
        : undefined,
  },
  "Large Thermal Refinery": {
    overclock: OVERCLOCK.normal(),
    // MTEIndustrialThermalCentrifuge: 1/(2.5 + 0.05 x coil tier) duration,
    // 0.8 x 0.95^coilTier EU, 8 per voltage tier plus 2 per solenoid voltage
    // tier (MV solenoid = 2).
    speed: (c) => 2.5 + 0.05 * c.tier(COIL),
    power: (c) => 0.8 * Math.pow(0.95, c.tier(COIL)),
    parallels: (c) => c.voltageTier * 8 + (c.tier(SOLENOID) + 2) * 2,
    // Its 2.9 tooltip scraped no knob at all, so both of the structure's
    // component ladders ride the table: 16 heating coils (speed and EU) and 6
    // solenoids (2 parallels per solenoid voltage tier). The 6 tiered glasses
    // are structural - checkMachine puts no number on them. (issue #11)
    controls: [SOLENOID_CONTROL, HEATING_COIL_CONTROL],
  },

  // -- Flat multiblocks -----------------------------------------------------
  "Alloy Blast Smelter": { overclock: OVERCLOCK.normal() },
  "Big Barrel Brewery": {
    overclock: OVERCLOCK.normal(),
    speed: 1.5,
    parallels: (c) => c.voltageTier * 4,
  },
  Boldarnator: {
    overclock: OVERCLOCK.normal(),
    speed: 3,
    power: 0.75,
    parallels: (c) => c.voltageTier * 8,
  },
  "Bricked Blast Furnace": { overclock: OVERCLOCK.normal() },
  "COMET - Compact Cyclotron": { overclock: OVERCLOCK.normal() },
  "Cryogenic Freezer": {
    // The rewritten MTECryogenicFreezer: 3x speed, 16 flat parallels, and
    // 10 L/s of gelid cryotheum to keep it running (not counted).
    overclock: OVERCLOCK.normal(),
    speed: 3,
    power: 0.9,
    parallels: 16,
  },
  "Density^2": {
    overclock: OVERCLOCK.normal(),
    speed: 2,
    parallels: (c) => Math.floor(c.voltageTier / 2) + 1,
  },
  "Dissolution Tank": { overclock: OVERCLOCK.normal() },
  "Distillation Tower": { overclock: OVERCLOCK.normal() },
  // The reference's "Furnace" is the singleblock, and it carries no
  // coefficients worth having. Listing it here would only tell the sub-tick
  // check it is a multiblock, which it is not.
  "Implosion Compressor": { overclock: OVERCLOCK.normal() },
  "Industrial Centrifuge": {
    overclock: OVERCLOCK.normal(),
    speed: 3,
    power: 0.9,
    parallels: (c) => c.voltageTier * 8,
    note: msg("Assumes max speed."),
  },
  "Industrial Extrusion Machine": {
    overclock: OVERCLOCK.normal(),
    speed: 3.5,
    parallels: (c) => c.voltageTier * 6,
  },
  "Large Scale Auto-Assembler v1.01": {
    overclock: OVERCLOCK.normal(),
    speed: 3,
    parallels: (c) => c.voltageTier * 2,
  },
  // MTEMegaDistillationTower: the mode follows the recipe map. Tower mode: 1.5x speed, 90% EU, 256 parallels.
  // Distillery mode: 2x speed, 50% EU, getMaxParallelRecipes = 256 * (1 + height / 2) with Java's whole division,
  // where height is the middle slices plus the top (checkMachine counts on past the last middle slice): 512, 512,
  // 768, 768 and 1024 parallels for 1 to 5 slices.
  "Mega Distillation Tower": {
    overclock: OVERCLOCK.normal(),
    speed: (c) => (c.recipeMap?.toLowerCase() === "distillery" ? 2 : 1.5),
    power: (c) => (c.recipeMap?.toLowerCase() === "distillery" ? 0.5 : 0.9),
    parallels: (c) =>
      c.recipeMap?.toLowerCase() === "distillery"
        ? 256 * (1 + Math.floor((Math.min(5, Math.max(1, Math.floor(c.value(MEGA_DT_HEIGHT)))) + 1) / 2))
        : 256,
    fullPowerPool: true,
    unlimitedTierSkip: true,
    // The dataset's own tower height carries made-up multipliers; ours follows the game.
    hidesControls: ["structure-tower-height"],
    controlsFor: (recipe) =>
      (recipe.source?.recipeMap ?? recipe.machineType ?? "").toLowerCase() === "distillery"
        ? [MEGA_DT_HEIGHT_CONTROL]
        : [],
    note: msg("Distillery mode: 512 parallels at 1 or 2 slices, 768 at 3 or 4, 1024 at the full 5. Tower mode has 256 parallels at any height."),
  },
  "Molecular Transformer": { overclock: OVERCLOCK.normal() },
  "Nuclear Salt Processing Plant": {
    overclock: OVERCLOCK.normal(),
    speed: 2.5,
    parallels: (c) => c.voltageTier * 2,
  },
  "Ore Washing Plant": {
    overclock: OVERCLOCK.normal(),
    speed: 5,
    parallels: (c) => c.voltageTier * 4,
  },
  // The lanthanide beamline chambers bypass ProcessingLogic entirely: raw
  // recipe duration, EU pinned to the hatch tier, no overclocking.
  "Source Chamber": { overclock: OVERCLOCK.none(), note: msg("Beam energy is not modelled.") },
  "Target Chamber": { overclock: OVERCLOCK.none(), note: msg("Beam energy is not modelled.") },
  "Thermic Heating Device": {
    overclock: OVERCLOCK.normal(),
    speed: 2.2,
    power: 0.9,
    parallels: (c) => c.voltageTier * 8,
  },
  "TurboCan Pro": { overclock: OVERCLOCK.normal(), speed: 2, parallels: (c) => c.voltageTier * 8 },
  "Vacuum Freezer": { overclock: OVERCLOCK.normal() },
  "Zhuhai - Fishing Port": {
    overclock: OVERCLOCK.normal(),
    parallels: (c) => (c.voltageTier + 1) * 2,
  },

  // -- Machines whose knobs the dataset has no control for -----------------
  "Industrial Arc Furnace": {
    overclock: (c) => OVERCLOCK.custom(row(ELECTRODES, c.tier(ELECTRODE)).oc),
    speed: (c) => row(ELECTRODES, c.tier(ELECTRODE)).speed,
    power: (c) => row(ELECTRODES, c.tier(ELECTRODE)).power,
    parallels: (c) => row(ELECTRODES, c.tier(ELECTRODE)).parallels,
    controls: [ELECTRODE_CONTROL],
    note: msg("Electrode durability, startup and blast mode's 16x power are not counted."),
  },
  "Industrial Cutting Factory": {
    overclock: OVERCLOCK.normal(),
    speed: (c) => row(SAWBLADES, c.tier(SAWBLADE)).speed,
    power: (c) => row(SAWBLADES, c.tier(SAWBLADE)).power,
    parallels: (c) => row(SAWBLADES, c.tier(SAWBLADE)).parallels * c.voltageTier,
    controls: [SAWBLADE_CONTROL],
  },
  "Magnetic Flux Exhibitor": {
    overclock: OVERCLOCK.normal(),
    speed: (c) => row(ELECTROMAGNETS, c.tier(ELECTROMAGNET)).speed,
    power: (c) => row(ELECTROMAGNETS, c.tier(ELECTROMAGNET)).power,
    parallels: (c) => row(ELECTROMAGNETS, c.tier(ELECTROMAGNET)).parallels,
    controls: [ELECTROMAGNET_CONTROL],
  },
  "Industrial Autoclave": {
    overclock: OVERCLOCK.normal(),
    speed: (c) => 1.25 + c.tier(COIL) * 0.25,
    power: (c) => (11 - c.tier(PIPE)) / 12,
    parallels: (c) => c.tier(ITEM_PIPE) * 12 + 12,
    controls: [FLUID_PIPE_CONTROL, ITEM_PIPE_CONTROL],
    normalizeConfig: normalizeFluidPipeSettings,
  },
  "Electric Implosion Compressor": {
    overclock: OVERCLOCK.normal(),
    parallels: (c) => Math.pow(4, c.tier(CONTAINMENT)),
    controls: [CONTAINMENT_CONTROL],
  },
  "Dissection Apparatus": {
    overclock: OVERCLOCK.normal(),
    speed: 3,
    power: 0.85,
    parallels: (c) => (c.tier(ITEM_PIPE) + 1) * 8,
    controls: [ITEM_PIPE_CONTROL],
    hidesControls: [PIPE],
  },
  "Industrial Sledgehammer": {
    // MTEIndustrialForgeHammer (the reference's anvil knob does not exist in
    // it): parallels are 6 x solenoid voltage tier x machine voltage tier
    // (MV solenoid = 2).
    overclock: OVERCLOCK.normal(),
    speed: 2,
    parallels: (c) => c.voltageTier * (c.tier(SOLENOID) + 2) * 6,
  },
  "Industrial Precision Lathe": {
    // MTEMultiLathe: flat 4x speed and 0.8x EU, with 8 parallels per ITEM
    // pipe casing tier (gt.blockcasings11, tin = 1). Its tooltip says "Pipe
    // Casing Tier", so the scraper offers it the fluid pipes; they are hidden.
    overclock: OVERCLOCK.normal(),
    speed: 4,
    power: 0.8,
    parallels: (c) => (c.tier(ITEM_PIPE) + 1) * 8,
    controls: [ITEM_PIPE_CONTROL],
    hidesControls: [PIPE],
    normalizeConfig: normalizeLatheSettings,
  },
  /**
   * kubatech's Extreme Entity Crusher. Its kill time, overclock (20-tick
   * floor, extra steps multiply the drops), infernals and drops are replayed
   * by extreme-entity-crusher.ts, which getOverclockedRecipeStats and
   * getMachineOutputMultiplier call. This entry supplies the knobs, the one
   * parallel, the summed hatch power getMaxInputEu reads, and the ritual's
   * quarter power for the draw check.
   */
  "Extreme Entity Crusher": {
    overclock: OVERCLOCK.perfect(),
    power: (c) => (c.tier(EEC_MODE) === 1 ? 0.25 : 1),
    parallels: 1,
    fullPowerPool: true,
    controls: EEC_CONTROLS,
    note: msg("An infernal kill also drops one random enchanted item, which is not listed."),
  },
  "Industrial Maceration Stack": {
    overclock: OVERCLOCK.normal(),
    speed: (c) => (c.tier(UPGRADE_CHIP) === 1 ? 6.4 : 1.6),
    parallels: (c) => (c.tier(UPGRADE_CHIP) === 1 ? 8 : 2) * c.voltageTier,
    controls: [UPGRADE_CHIP_CONTROL],
  },
  "Industrial Mixing Machine": {
    overclock: OVERCLOCK.normal(),
    // MTEIndustrialMixer: 1 / (1 + itemPipeTier + 1) duration, tin pipe = 3x.
    speed: (c) => c.tier(ITEM_PIPE) + 3,
    parallels: (c) => c.voltageTier * 8,
    controls: [ITEM_PIPE_CONTROL],
    // The recipe map is what a node carries until a handler is chosen, and the
    // scraper gave it the fluid pipe casings. This machine takes item ones.
    aliases: ["Multiblock Mixer"],
    hidesControls: [PIPE],
  },
  /**
   * The Utupu-Tanuri (MTEIndustrialDehydrator), exported under two recipe
   * maps: Dehydrator recipes start from 0 K, Vacuum Furnace recipes carry a
   * real heat requirement (sulfur froth: 7200 K). Both run the same logic,
   * including validateRecipe's minimum heat: 220% speed, half the EU/t, four
   * fixed parallels, and off its RAW coil heat (no 100 K per voltage tier) a
   * 5% EU discount per 900 K over the requirement and a perfect overclock per
   * 1800 K.
   *
   * Deliberately diverges from the reference, which asks the player for the
   * heat difference and spends it as a 5% SPEED bonus per 900 K step. The mod
   * source is explicit (setHeatOC + setHeatDiscount on raw coil heat), so the
   * coefficient check skips this machine.
   */
  "Multiblock Dehydrator": {
    aliases: ["Utupu-Tanuri", "Vacuum Furnace"],
    overclock: HEAT_OVERCLOCK,
    speed: 2.2,
    power: 0.5,
    parallels: 4,
    controls: [{ ...HEATING_COIL_CONTROL, minimumHeatFromSpecialValue: true }],
  },
  "Industrial Wire Factory": {
    // MTEIndustrialWireMill: throughput is 0.5 x item pipe tier, so a tin
    // pipe runs at HALF speed and brass (tier 2) breaks even.
    overclock: OVERCLOCK.normal(),
    speed: (c) => 0.5 * (c.tier(ITEM_PIPE) + 1),
    power: 0.75,
    parallels: (c) => c.voltageTier * 4,
    controls: [ITEM_PIPE_CONTROL],
    hidesControls: [PIPE],
  },
  "Amazon Warehousing Depot": {
    // MTEIndustrialPackager: throughput is item pipe tier + 1, tin included.
    overclock: OVERCLOCK.normal(),
    speed: (c) => c.tier(ITEM_PIPE) + 2,
    power: 0.75,
    parallels: (c) => c.voltageTier * 16,
    controls: [ITEM_PIPE_CONTROL],
    hidesControls: [PIPE],
  },
  // MTEPreciseAssembler's normal Assembler handler. Keep its dedicated
  // Precise Assembler recipe map separate: the two modes have different math.
  "Precise Auto-Assembler MT-3662": {
    recipeTierFromBase: true,
    overclock: OVERCLOCK.normal(),
    speed: 2,
    power: 1,
    parallels: (c) => 16 * 2 ** c.tier("preciseCasing"),
    controls: [PRASS_NORMAL_CASING, PRASS_MACHINE_CASING],
    inputVoltageTierLimit: prassInputVoltageLimit,
    note: msg("Normal Assembler mode. Requires EV+ glass. Unit casings set parallels; machine casings limit working voltage, with UHV unlocking all tiers."),
  },
  "Precise Assembler": {
    overclock: OVERCLOCK.normal(),
    speed: 1,
    power: 1,
    parallels: 1,
    controls: [PRASS_PRECISE_CASING, PRASS_MACHINE_CASING],
    inputVoltageTierLimit: prassInputVoltageLimit,
    recipeGate: (c) => (c.recipeSpecialValue ?? 0) > c.tier("preciseCasing") + 1
      ? t("This precise recipe requires a higher unit casing tier.")
      : undefined,
    note: msg("Precise mode. Unit casings unlock recipes, not extra parallels or speed. Requires EV+ glass; UHV machine casings remove the voltage cap."),
  },
  "Hyper-Intensity Laser Engraver": {
    // MTEIndustrialLaserEngraver caps OCs at source tier + 1 - raw recipe
    // tier, and rejects higher recipes even if the energy supply could pay.
    overclock: (c) => ({
      ...OVERCLOCK.normal(),
      maxNormal: Math.max(0, hileSourceAt(c.tier("laserSource")).ordinal + 1 - (c.recipeVoltageTier ?? 0)),
    }),
    recipeGate: (c) => {
      const source = hileSourceAt(c.tier("laserSource"));
      return source.ordinal < 13 && (c.recipeVoltageTier ?? 0) > source.ordinal + 1
        ? t("Laser source tier too low: {tier} permits recipes up to one tier above it. Select a higher-tier laser source and matching glass.", { tier: source.tier })
        : undefined;
    },
    speed: 3.5,
    power: 0.8,
    parallels: (c) => Math.floor(Math.cbrt(c.value("laserSource"))),
    controls: [HILE_SOURCE_CONTROL],
    hidesControls: ["laserAmperage"],
    normalizeConfig: normalizeHileSettings,
    note: msg("Laser source sets parallels and the recipe/overclock ceiling; it supplies no power. Assumes glass at least the source tier. UEV+ sources allow one multi-amp energy hatch."),
  },
  "Transcendent Plasma Mixer": {
    overclock: OVERCLOCK.none(),
    power: 10,
    parallels: (c) => c.value("plasmaMixerParallels"),
    controls: [PLASMA_MIXER_PARALLEL_CONTROL],
  },
  "Neutron Activator": {
    overclock: OVERCLOCK.none(),
    speed: (c) => neutronActivatorSpeed(c.value("speedingPipeCasing")),
    quantiseDuration: quantiseNeutronActivatorDuration,
    unlimitedTierSkip: true,
    power: 0,
    controls: [NEUTRON_PIPE_CONTROL],
    note: msg("Assumes neutron kinetic energy is in the recipe's range. Accelerator hatch power is not counted."),
  },
  /**
   * MTENaquadahFuelRefinery: 4 parallels per field restriction coil tier
   * (getMaxParallelRecipes = 4 x tier), and each coil tier above the recipe's
   * own minimum - exported as the recipe's special value, 1 through 4 - is one
   * PERFECT overclock (setMaxOverclocks(tier - mSpecialValue) with
   * enablePerfectOverclock). Extra voltage past those steps buys nothing. The
   * scraper misread the coils as heating coils, hence hidesControls.
   */
  "Naquadah Fuel Refinery": {
    overclock: (c) =>
      OVERCLOCK.perfect(Math.max(0, c.tier(FIELD_COIL) + 1 - (c.recipeSpecialValue ?? 1))),
    parallels: (c) => 4 * (c.tier(FIELD_COIL) + 1),
    unlimitedTierSkip: true,
    controls: [FIELD_COIL_CONTROL],
    hidesControls: [COIL],
  },
  "Endothermic Fridge": {
    overclock: (c) => OVERCLOCK.perfectThenNormal(c.tier("fridgeCoolant")),
    // Its speed boost ramps from 1 to 1.5 while it runs (cryotheum only
    // speeds the ramp), so steady state is the full 1.5.
    speed: 1.5,
    parallels: 256,
    controls: [COOLANT_CONTROL],
    note: msg("Assumes fully ramped up. Coolant consumption is not counted."),
  },

  // -- Flat multiblocks, second batch --------------------------------------
  "Large Electric Compressor": {
    overclock: OVERCLOCK.normal(),
    speed: 2,
    power: 0.9,
    parallels: (c) => c.voltageTier * 2,
  },
  "Hot Isostatic Pressurization Unit": {
    overclock: OVERCLOCK.normal(),
    speed: 3.5,
    power: 0.75,
    parallels: (c) => c.voltageTier * 4,
    note: msg("Assumes it is not overheated."),
  },
  "Neutronium Compressor": { overclock: OVERCLOCK.normal(), parallels: 8 },
  /**
   * bartworks' Bacterial Vat (bacterial-vat.ts): normal overclocks; its fluids scale with the output hatch's
   * fill, which getMachineOutputMultiplier and applyRecipeInputOverrides apply; glass and radiation gate it.
   */
  "Bacterial Vat": {
    overclock: OVERCLOCK.normal(),
    controlsFor: (recipe) => getVatControls(recipe),
    recipeGate: (c) => (c.recipe ? getVatGateReason(c.recipe, c.settings) : undefined),
  },
  /**
   * MTETreeFarm (tree-growth-simulator.ts): a fixed 100-tick run at VP[t] whatever the voltage, which
   * getOverclockedRecipeStats replays; outputs scale by t, each mode's tool and a Forestry sapling's genes.
   */
  "Tree Growth Simulator": {
    overclock: OVERCLOCK.none(),
    cycleTicks: TGS_TICKS,
    parallels: 1,
    controlsFor: (recipe) => getTgsControls(recipe),
  },
  "Research Station": { overclock: OVERCLOCK.normal(), aliases: ["Research station"] },

  // -- Machines our dataset names differently from the reference -----------
  "Multiblock Electrolyzer": {
    aliases: ["Industrial Electrolyzer"],
    overclock: OVERCLOCK.normal(),
    speed: 2.8,
    power: 0.9,
    parallels: (c) => c.voltageTier * 4,
  },
  "Large Sifter": {
    aliases: ["Large Sifter Control Block"],
    overclock: OVERCLOCK.normal(),
    speed: 5,
    power: 0.75,
    parallels: (c) => c.voltageTier * 4,
  },
  "Industrial Forming Press": {
    aliases: ["Industrial Material Press"],
    overclock: OVERCLOCK.normal(),
    speed: 6,
    parallels: (c) => c.voltageTier * 4,
  },
  "Industrial Coke Oven": {
    // "Coke Oven" is this map's name in older datasets and saved plans. The
    // Railcraft brick Coke Oven shares that name but never has the slices
    // control, which the parallel and overclock guards below key on.
    aliases: ["Coke Oven"],
    // MTECokeOven assigns recipe.mDuration directly: a voltage saved on a
    // brick-oven node must not buy it overclocks.
    overclock: (c) => c.value(COKE_SLICES) > 0 ? OVERCLOCK.normal() : OVERCLOCK.none(),
    // Coils are a 2% EU discount each, compounding, and nothing else:
    // MTEIndustrialCokeOven bills 0.98^(coil tier + 1), cupronickel included.
    power: (c) => 0.98 ** (c.tier(COIL) + 1),
    parallels: (c) => {
      const slices = c.value(COKE_SLICES);
      if (slices === 0) {
        // No slices control means this is the Railcraft brick Coke Oven
        // matched through the legacy alias: one op at a time.
        return 1;
      }
      const heatProof = c.tier(COKE_CASING) === 1;
      const base = heatProof ? 32 : 16;
      const perSlice = heatProof ? 16 : 8;
      return base + (slices - 1) * perSlice;
    },
    note: msg("Eternal coils are needed for more than 15 slices."),
  },
  "Advanced Coke Oven": {
    // Railcraft's TileBlastFurnace has no EU hatches or overclocks and runs one
    // recipe at a time. Its separate fuel slot is exported with the recipes.
    overclock: OVERCLOCK.none(),
    parallels: 1,
  },

  // MTEMassFabricator, in-game "Matter Fabrication CPU" (dataset map
  // gtpp.recipe.matterfab2 is named "Matter Fabricator"): setEuModifier(0.8F)
  // and enablePerfectOverclock(). getMaxParallelRecipes() is 64 in scrap mode
  // and 8 x voltage tier in UU mode; the reference reads the mode off the
  // recipe, and the scrap-to-UU-Amplifier recipes are exactly the LV ones.
  "Matter Fabricator": {
    aliases: ["Matter Fabrication CPU"],
    overclock: OVERCLOCK.perfect(),
    speed: 1,
    power: 0.8,
    parallels: (c) => (c.recipeVoltageTier === 1 ? 64 : 8 * c.voltageTier),
  },

  // -- Remaining machines whose formulas need no recipe metadata -----------
  "Pseudostable Black Hole Containment Field": {
    overclock: OVERCLOCK.normal(),
    speed: 5,
    power: 0.7,
    parallels: (c) => c.voltageTier * 8,
    note: msg("Parallels also depend on stability, which is not modelled."),
  },
  // -- Singleblocks the dataset's raw numbers get wrong ---------------------
  /**
   * The arc furnace family is the one basic-machine line registered with
   * `setMachineAmperage(3)` and `setMachineEUtMultiplier(3)`: it runs every
   * recipe at triple the written EU/t, working with 3 amps of its tier. The
   * exported recipes (and the oracle's runtime ladder, which used a plain
   * calculator) carry the raw numbers, so without this entry the planner
   * under-reports arc furnace power threefold. The Plasma Arc Furnace shares
   * the recipe map but is registered plain - it must NOT get this entry.
   */
  "Arc Furnace": {
    kind: "single",
    overclock: OVERCLOCK.normal(),
    power: 3,
    amperage: 3,
  },
  /** The UV+ tiers of the same family, renamed at registration. */
  "Short Circuit Heater": {
    kind: "single",
    overclock: OVERCLOCK.normal(),
    power: 3,
    amperage: 3,
  },
  /**
   * GT++'s Electric Auto Workbench (MTEElectricAutoWorkbench, LV through UV):
   * the placeable machine that runs crafting-grid recipes. In normal crafting
   * mode every craft costs a flat 2048 EU, input is capped at the tier's
   * voltage, and a successful craft re-runs the next tick, so the machine is
   * exactly a perfect-overclocking singleblock: recipe-rules.ts seeds its
   * handler at LV's 2048/32 = 64 ticks and 32 EU/t, and each tier quarters
   * the duration at unchanged energy per craft. Three steps reach the one-
   * craft-per-tick ceiling at EV; past that the game neither speeds up nor
   * charges more, hence the cap.
   */
  "Auto Workbench": {
    kind: "single",
    overclock: OVERCLOCK.perfect(3),
  },

  // -- Steam multiblocks -----------------------------------------------------
  // All eight share STEAM_MULTIBLOCK's logic; see its comment. The dataset
  // bakes the tooltip's "125% Speed" into these handlers' durationTicks: the
  // HIGH PRESSURE build's throughput against the 2x-slower bronze singleblock
  // (2 / 1.6 = 1.25). machineTableSeedsFromBase drops that bake, and these
  // coefficients apply to the recipe's own base.
  "Steam Grinder": STEAM_MULTIBLOCK,
  "Steam Squasher": STEAM_MULTIBLOCK,
  "Steam Separator": STEAM_MULTIBLOCK,
  "Steam Purifier": STEAM_MULTIBLOCK,
  "Steam Presser": STEAM_MULTIBLOCK,
  "Steam Blender": STEAM_MULTIBLOCK,
  "Steam Fuser": STEAM_MULTIBLOCK,
  "Steam Hearth": {
    // MTESteamFurnaceMulti, same logic as its seven siblings, but its map is
    // vanilla smelting: the dataset's base is the 200-tick vanilla smelt while
    // the machine runs GT's fixed 128t/4EU furnace recipe. 200 / (128 x 1.6)
    // = 0.9765625, so the shown duration lands on the game's own 204 ticks
    // basic and 102 high pressure.
    overclock: OVERCLOCK.none(),
    parallels: 8,
    speed: (c) => 0.9765625 * (c.tier(STEAM_PRESSURE) + 1),
    power: (c) => 1.25 * (c.tier(STEAM_PRESSURE) + 1),
    recipeGate: (c) => steamVoltageGate(c, 1),
    controls: [STEAM_PRESSURE_CONTROL],
  },

  "Spinmatron-2737": {
    overclock: OVERCLOCK.normal(),
    // MTESpinmatron: light mode runs at 4x (and demands hatches three tiers
    // over the recipe), standard and heavy at 3x; heavy pays 16x EU and
    // divides parallels by 32. Parallels floor at each step like the code.
    speed: (c) => (c.tier(SPIN_MODE) === 1 ? 4 : 3),
    power: (c) => 0.7 * (c.tier(SPIN_MODE) === 2 ? 16 : 1),
    parallels: (c) =>
      Math.max(
        1,
        Math.floor(
          Math.floor(c.value(TURBINE_TIER) * 4 * (c.tier(SPIN_FUEL) === 1 ? 1.25 : 1)) /
            (c.tier(SPIN_MODE) === 2 ? 32 : 1),
        ),
      ),
    controls: [SPIN_MODE_CONTROL, TURBINE_TIER_CONTROL, SPIN_FUEL_CONTROL],
  },

  // -- Plain "N parallels per voltage tier" multis the reference never had ---
  // Each transcribed from its GT5-Unofficial class in
  // gregtech.common.tileentities.machines.multi; the Fluid Shaper alone is
  // also in the reference and checked against its fixture.
  // MTEIndustrialChemicalBath: setSpeedBonus(1F / 5F), 4 * GTUtility.getTier.
  "Industrial Chemical Bath": {
    overclock: OVERCLOCK.normal(),
    speed: 5,
    parallels: (c) => c.voltageTier * 4,
  },
  // MTEIndustrialBendingMachine: setSpeedBonus(1F / 6F), 6 * GTUtility.getTier.
  "Industrial Bending Machine": {
    overclock: OVERCLOCK.normal(),
    speed: 6,
    parallels: (c) => c.voltageTier * 6,
  },
  // MTEIndustrialChisel: setSpeedBonus(1F / 3F), setEuModifier(0.75F),
  // 16 * GTUtility.getTier.
  "Industrial 3D Copying Machine": {
    overclock: OVERCLOCK.normal(),
    speed: 3,
    power: 0.75,
    parallels: (c) => c.voltageTier * 16,
  },
  // MTEMassSolidifier: 10 * GTUtility.getTier, setEuModifier(0.8F), and a
  // momentum speed ramp from 1x to 3x while running.
  "Mass Solidifier": {
    overclock: OVERCLOCK.normal(),
    speed: 3,
    power: 0.8,
    parallels: (c) => c.voltageTier * 10,
    note: msg("Assumes max speed."),
  },
  // MTEFluidShaper: (2 + 3 per width expansion) * GTUtility.getTier,
  // setEuModifier(0.8F), the same momentum ramp as the Mass Solidifier.
  "Fluid Shaper": {
    overclock: OVERCLOCK.normal(),
    speed: 3,
    power: 0.8,
    parallels: (c) => c.voltageTier * (2 + 3 * c.value(WIDTH_EXPANSION)),
    controls: [WIDTH_EXPANSION_CONTROL],
    note: msg("Assumes max speed."),
  },
  // MTELatex: setSpeedBonus(1F / 2F), setEuModifier(0.85F), 8 * GTUtility
  // .getTier doubled by an Elastic Singularity in the controller slot. The
  // item pipe casings' rubber cost discount changes INPUT amounts, which the
  // table cannot express.
  "L.A.T.E.X.": {
    overclock: OVERCLOCK.normal(),
    speed: 2,
    power: 0.85,
    parallels: (c) => c.voltageTier * (c.tier(LATEX_SINGULARITY) === 1 ? 16 : 8),
    controls: [LATEX_SINGULARITY_CONTROL],
    note: msg("Rubber cost discounts are not counted."),
  },
  // MTEAdvDistillationTower: mode follows the recipe map. The reference only
  // models distillery mode and charges 85% EU; Java charges 15%. mHeight is
  // the top layer's zero-based index, so (mHeight + 1) is total structure height.
  "Dangote Distillus": {
    overclock: OVERCLOCK.normal(),
    speed: (c) => c.recipeMap?.toLowerCase() === "distillery" ? 2 : 3,
    power: (c) => c.recipeMap?.toLowerCase() === "distillery" ? 0.15 : 1,
    // getMaxParallelRecipes: 2 * floor((mHeight + 1) / 3f) * getTier(voltage), mHeight + 1 the layers.
    parallels: (c) =>
      c.recipeMap?.toLowerCase() === "distillery"
        ? 2 * Math.floor(c.value(DISTILLUS_HEIGHT) / 3) * c.voltageTier
        : 12,
    recipeTierFromBase: true,
    hidesControls: ["machineParallel", "voltageParallel"],
    controlsFor: (recipe) =>
      (recipe.source?.recipeMap ?? recipe.machineType ?? "").toLowerCase() === "distillery"
        ? [DISTILLUS_HEIGHT_CONTROL]
        : [],
    note: msg("Distillery mode: 2 parallels per voltage tier for every 3 layers of height (8 at the full 12). Tower mode has 12 parallels whatever the height. Power comes from ordinary energy hatches; multi-amp and laser hatches are not supported."),
  },
  /**
   * goodgenerator's MTEExtremeHeatExchanger. Its recipes carry no duration
   * (ExtremeHeatExchangerRecipe passes 0, which the dataset clamps to one
   * tick). checkProcessing_EM sets mMaxProgresstime = 20 and drains up to the
   * recipe's hot fluid once per cycle; onRunningTick turns water into steam
   * so each cycle matches the recipe's water and steam. The amounts are per
   * second, as NEI labels them. No energy hatch, parallels or overclocks.
   */
  "Extreme Heat Exchanger": {
    cycleTicks: 20,
    overclock: OVERCLOCK.none(),
  },
  // ---- Twist Space Technology 0.8.0 (see the note above TST_UNLIMITED_PARALLELS) ----

  "Holy Separator": {
    // GT_TileEntity_HolySeparator: speedBonus 0.9^T (T = getTotalPowerTier), 8 parallels per
    // middle piece, perfect overclocks from 16 pieces. Not aliased to its fake-cutting-saw map,
    // whose display name "Cutting Machine" is GT's own singleblock.
    speed: (c) => 1 / 0.9 ** tstTotalPowerTier(c),
    parallels: (c) => 8 * c.value(HOLY_SEPARATOR_PIECES),
    overclock: (c) => (c.value(HOLY_SEPARATOR_PIECES) >= 16 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [countControl(HOLY_SEPARATOR_PIECES, msg("Middle Pieces"), [1, 2, 4, 8, 16, 32, 64])],
  },
  "Intensify Chemical Distorter": {
    // Own map: 16 parallels at base speed; Large Chemical Reactor mode: 1024 parallels, 10x.
    // Always perfect. validateRecipe refuses a special value above the coil's heat.
    aliases: ["Intense Chemical Distorter"],
    speed: (c) => (c.recipeMap === "Large Chemical Reactor" ? 10 : 1),
    parallels: (c) => (c.recipeMap === "Large Chemical Reactor" ? 1024 : 16),
    overclock: OVERCLOCK.perfect(),
    controls: [HEATING_COIL_CONTROL],
    recipeGate: (c) =>
      (c.recipeSpecialValue ?? 0) > coilHeat(c)
        ? t("This recipe needs coils of at least {heat} K.", { heat: c.recipeSpecialValue ?? 0 })
        : undefined,
  },
  "Magnetic Domain Constructor": {
    // speedBonus 0.75^T; 64 parallels per ring (the main piece is the first).
    speed: (c) => 1 / 0.75 ** tstTotalPowerTier(c),
    parallels: (c) => 64 * c.value(MAGNETIC_DOMAIN_RINGS),
    overclock: OVERCLOCK.normal(),
    controls: [countControl(MAGNETIC_DOMAIN_RINGS, msg("Rings"), [1, 2, 3, 4, 6, 8, 12, 16])],
  },
  "Magnetic Drive Pressure Former": {
    // Extruder mode 8x, bender, press and hammer 16x, each times (1 + coil tier); 0.75 EU;
    // 1024 parallels; perfect except in extruder mode below Infinity coils (tier 11).
    speed: (c) => (c.recipeMap === "Extruder" ? 8 : 16) * (1 + c.tier(COIL)),
    power: 0.75,
    parallels: 1024,
    overclock: (c) =>
      c.recipeMap !== "Extruder" || c.tier(COIL) >= 11 ? OVERCLOCK.perfect() : OVERCLOCK.normal(),
    controls: [HEATING_COIL_CONTROL],
  },
  '"Mini" Magnetic Mixer': {
    // GT_TileEntity_MagneticMixer: speedBonus 0.8^T, unlimited parallels, normal overclocks.
    speed: (c) => 1 / 0.8 ** tstTotalPowerTier(c),
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.normal(),
    // The mixer map's primary machine lends every handler its parallels-per-tier knob.
    hidesControls: ["voltageParallel"],
  },
  "Miracle Top": {
    // R rings (top + middles + end, 2 to 16): speedBonus 1 / 4R, 128R parallels, perfect from 8.
    aliases: ["Quantum Inversion"],
    speed: (c) => 4 * c.value(MIRACLE_TOP_RINGS),
    parallels: (c) => 128 * c.value(MIRACLE_TOP_RINGS),
    overclock: (c) => (c.value(MIRACLE_TOP_RINGS) >= 8 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [countControl(MIRACLE_TOP_RINGS, msg("Rings"), [2, 4, 6, 8, 10, 12, 14, 16])],
  },
  "Molecule Deconstructor": {
    // speedBonus 0.9^T; 24 parallels per piece (1 + middles); perfect from 16 pieces.
    speed: (c) => 1 / 0.9 ** tstTotalPowerTier(c),
    parallels: (c) => 24 * c.value(MOLECULE_DECONSTRUCTOR_PIECES),
    overclock: (c) => (c.value(MOLECULE_DECONSTRUCTOR_PIECES) >= 16 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [countControl(MOLECULE_DECONSTRUCTOR_PIECES, msg("Pieces"), [1, 2, 4, 8, 16, 32])],
    hidesControls: ["voltageParallel"],
  },
  "Physical Form Switcher": {
    // speedBonus 0.9^T, unlimited parallels, normal overclocks; recipe tier at most the glass's.
    speed: (c) => 1 / 0.9 ** tstTotalPowerTier(c),
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.normal(),
    controls: [TST_GLASS_CONTROL],
    recipeGate: tstGlassGate,
  },
  "Precise High-Energy Photonic Quantum Master": {
    // speedBonus 10000 / (10000 + summed casing increments), halved again in laser engraver
    // mode; 256 parallels engraving, 16 on its own map; perfect with any UMV+ casing.
    aliases: ["Precise High-Energy Photonic Quantum Manipulator"],
    speed: (c) => {
      const casing = c.tier(PHOTON_UPGRADES);
      const increment = casing === 0 ? 0 : 25 * PHOTON_UPGRADE_INCREMENTS[casing - 1]!;
      return ((10000 + increment) / 10000) * (c.recipeMap === "Laser Engraver" ? 2 : 1);
    },
    parallels: (c) => (c.recipeMap === "Laser Engraver" ? 256 : 16),
    overclock: (c) => (c.tier(PHOTON_UPGRADES) >= 12 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [
      choiceControl(PHOTON_UPGRADES, msg("Upgrade Casings"), [
        msg("None"),
        ...PHOTON_UPGRADE_TIERS.map((tier) => `25 ${tier} Upgrades`),
      ]),
    ],
    note: msg("Assumes all 25 upgrade casings are one tier."),
  },
  Silksong: {
    // Hatch mode: speedBonus 0.85^T / coil (1 to 14), 32 x pieces x coil parallels, perfect from
    // 94 pieces. With 94+ pieces and no energy hatch it runs wireless instead: fixed 188-tick
    // batches at the recipe's own EU, which these numbers do not describe.
    speed: (c) => (c.tier(COIL) + 1) / 0.85 ** tstTotalPowerTier(c),
    parallels: (c) => 32 * c.value(SILKSONG_PIECES) * (c.tier(COIL) + 1),
    overclock: (c) => (c.value(SILKSONG_PIECES) >= 94 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [HEATING_COIL_CONTROL, countControl(SILKSONG_PIECES, msg("Middle Pieces"), [1, 2, 4, 8, 16, 32, 64, 94])],
    note: msg("With energy hatches. Wireless mode (94+ pieces, no hatches) runs fixed batches not shown here."),
  },
  "Space Scaler": {
    // Field tier 1: base speed, normal overclocks; tier 2+: 10x and perfect. Unlimited parallels.
    speed: (c) => (c.value(TST_FIELD_TIER) >= 2 ? 10 : 1),
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: (c) => (c.value(TST_FIELD_TIER) >= 2 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [TST_FIELD_TIER_CONTROL],
    hidesControls: ["machineParallel"],
    note: msg("Particle collider mode from field tier 4 multiplies outputs by 1 + 4 x (tier - 3); not counted here."),
  },
  "Crystalline Infinitier": {
    // Autoclave 4x, chemical bath 16x, own map 1x; EU 1 / field tier; parallels glass tier x
    // field tier x T; perfect from field tier 3. validateRecipe: special value at most the field tier.
    speed: (c) => (c.recipeMap === "Autoclave" ? 4 : c.recipeMap === "Chemical Bath" ? 16 : 1),
    power: (c) => 1 / Math.max(1, c.value(TST_FIELD_TIER)),
    parallels: (c) => tstGlassTier(c) * c.value(TST_FIELD_TIER) * tstTotalPowerTier(c),
    overclock: (c) => (c.value(TST_FIELD_TIER) >= 3 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [TST_FIELD_TIER_CONTROL, TST_GLASS_CONTROL],
    recipeGate: (c) =>
      (c.recipeSpecialValue ?? 0) > c.value(TST_FIELD_TIER)
        ? t("This recipe needs field tier {tier} or higher.", { tier: c.recipeSpecialValue ?? 0 })
        : undefined,
    note: msg("A new controller runs autoclave mode at base speed until its mode is switched once."),
  },
  ElvenWorkshop: {
    // GTCM_ElvenWorkshop (and its Legacy twin): one parallel, base speed, always perfect.
    aliases: ["Mana Infuser", "Rune Engraver"],
    parallels: 1,
    overclock: OVERCLOCK.perfect(),
  },
  "Industrial Magnetar Separator": {
    // speedBonus 0.25, EU 0.8, 4 parallels per getTier(summed hatch voltage); normal hatches only.
    speed: 4,
    power: 0.8,
    parallels: (c) => 4 * c.voltageTier,
    overclock: OVERCLOCK.normal(),
  },
  "Integrated Assembly Matrix": {
    // Nanites in its one nanite bus (never consumed) set speed; gold doubles the 128 parallels.
    speed: (c) => 1 / ASSEMBLY_MATRIX_NANITE_OPTIONS[c.tier(ASSEMBLY_MATRIX_NANITES)]![1],
    parallels: (c) => (ASSEMBLY_MATRIX_NANITE_OPTIONS[c.tier(ASSEMBLY_MATRIX_NANITES)]![2] ? 256 : 128),
    overclock: OVERCLOCK.normal(),
    controls: [
      choiceControl(
        ASSEMBLY_MATRIX_NANITES,
        msg("Nanites"),
        ASSEMBLY_MATRIX_NANITE_OPTIONS.map(([label]) => label),
      ),
    ],
    note: msg("Runs only recipes on its data sticks, and only those whose EU/t fits one hatch's voltage."),
  },
  "Large Canner": {
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.perfect(),
  },
  "Large Industrial Coking Factory": {
    // speedBonus 1 / (coil tier + 1), unlimited parallels, normal overclocks.
    aliases: ["Coking Factory Recipes"],
    speed: (c) => c.tier(COIL) + 1,
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.normal(),
    controls: [HEATING_COIL_CONTROL],
  },
  "Manufacturing Center": {
    // MultiUse Core IV to UV: speedBonus 1 / (1.2 + 0.5 x steps), EU 1 - 0.15 x steps; 2
    // parallels per getTier(summed hatch voltage); recipe tier at most the core's.
    speed: (c) => 1.2 + 0.5 * c.tier(MANUFACTURING_CORE),
    power: (c) => 1 - 0.15 * c.tier(MANUFACTURING_CORE),
    parallels: (c) => 2 * c.voltageTier,
    overclock: OVERCLOCK.normal(),
    controls: [choiceControl(MANUFACTURING_CORE, msg("Core"), ["IV Core", "LuV Core", "ZPM Core", "UV Core"])],
    recipeGate: (c) =>
      (c.recipeVoltageTier ?? 0) > 5 + c.tier(MANUFACTURING_CORE)
        ? t("This recipe needs a core of at least its own voltage tier.")
        : undefined,
    note: msg("A single energy hatch gives it 2 amps, but extra voltage then buys no amperage overclocks."),
  },
  '"Mini" Household Cell Fragmentizer': {
    // TST_MegaMacerator: 8x when the glass outranks the recipe (or is UMV), else 1x; normal
    // overclocks (its perfect-overclock setting is never read); parallels by containment block.
    speed: (c) => (tstGlassTier(c) >= 12 || tstGlassTier(c) > (c.recipeVoltageTier ?? 0) ? 8 : 1),
    parallels: (c) => [128, 32768, TST_UNLIMITED_PARALLELS][c.tier(FRAGMENTIZER_BLOCK)]!,
    overclock: OVERCLOCK.normal(),
    controls: [
      TST_GLASS_CONTROL,
      choiceControl(FRAGMENTIZER_BLOCK, msg("Containment"), ["Damascus Steel Block", "Neutronium Block", "Universium Block"]),
    ],
    recipeGate: tstGlassGate,
  },
  "Mega Solar Panel Factory": {
    // speedBonus 1 / (component casing meta + 1), LV casing 1x to MAX 14x; perfect.
    speed: (c) => c.tier(SOLAR_FACTORY_CASING) + 1,
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.perfect(),
    controls: [
      choiceControl(SOLAR_FACTORY_CASING, msg("Component Casing"), PHOTON_UPGRADE_TIERS.map((tier) => `${tier} Casing`)),
    ],
  },
  "Micro SpaceTime Fabricatorio": {
    // Field tier t above 2 gives speedBonus 2 / ((t - 1)(t - 2)); 16 parallels; perfect from tier 2.
    aliases: ["Micro SpaceTime Fabricatorio Recipes"],
    speed: (c) => {
      const above = c.value(MSTF_FIELD_TIER) - 2;
      return above > 0 ? ((above + 1) * above) / 2 : 1;
    },
    parallels: 16,
    overclock: (c) => (c.value(MSTF_FIELD_TIER) > 1 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [countControl(MSTF_FIELD_TIER, msg("Field Tier"), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    note: msg("A Seed of Space and Time doubles every output of a run; not counted here."),
  },
  Scavenger: {
    // speedBonus 0.8^T, EU 0.6, unlimited parallels, normal overclocks.
    speed: (c) => 1 / 0.8 ** tstTotalPowerTier(c),
    power: 0.6,
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.normal(),
  },
  "Thermal Energy Devourer": {
    // coef = 1 + the highest tier inside the hatches' total EU/t. High Speed mode: speedBonus
    // 0.5 / coef, 1024 parallels; Devourer mode: EU 1 / coef, unlimited parallels.
    speed: (c) => (c.tier(DEVOURER_MODE) === 0 ? 2 * (1 + tstTotalPowerTierWithin(c)) : 1),
    power: (c) => (c.tier(DEVOURER_MODE) === 1 ? 1 / (1 + tstTotalPowerTierWithin(c)) : 1),
    parallels: (c) => (c.tier(DEVOURER_MODE) === 0 ? 1024 : TST_UNLIMITED_PARALLELS),
    overclock: OVERCLOCK.normal(),
    controls: [choiceControl(DEVOURER_MODE, msg("Mode"), [msg("High Speed"), msg("Devourer")])],
    note: msg("With energy hatches. An Energised Tesseract switches it to wireless batches not shown here."),
  },
  "Vacuum Filter Extractor": {
    // speedBonus 1 / (1 + T), EU 0.5, unlimited parallels; perfect in distillery mode only.
    speed: (c) => 1 + tstTotalPowerTier(c),
    power: 0.5,
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: (c) => (c.recipeMap === "Distillery" ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
  },
  "Advanced Mega Oil Cracker": {
    // speedBonus 0.5, EU 1 / (coil tier + 1), 256 parallels, perfect with Hypogen coils or better.
    speed: 2,
    power: (c) => 1 / (c.tier(COIL) + 1),
    parallels: 256,
    overclock: (c) => (c.tier(COIL) >= 12 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [HEATING_COIL_CONTROL],
  },
  "Advanced Circuit Assembly Line": {
    // 16 parallels at base speed and EU, always perfect.
    parallels: 16,
    overclock: OVERCLOCK.perfect(),
    note: msg("Needs the circuit's imprint, and runs only recipes whose EU/t fits one amp of its single hatch."),
  },
  "Core Device of Human Power Generation Facility": {
    // A fluid heater: speedBonus 1 / (coil tier + 1), unlimited parallels, perfect.
    speed: (c) => c.tier(COIL) + 1,
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.perfect(),
    controls: [HEATING_COIL_CONTROL],
  },
  "Giant Vacuum Drying Furnace": {
    // speedBonus 0.8^T / (0.5 x (coil tier + 1)); 32 x pieces x (coil tier + 1) parallels; normal.
    speed: (c) => (0.5 * (c.tier(COIL) + 1)) / 0.8 ** tstTotalPowerTier(c),
    parallels: (c) => 32 * c.value(DRYING_FURNACE_PIECES) * (c.tier(COIL) + 1),
    overclock: OVERCLOCK.normal(),
    controls: [HEATING_COIL_CONTROL, countControl(DRYING_FURNACE_PIECES, msg("Middle Pieces"), [1, 2, 4, 8, 16, 32])],
    // Both its maps' primary machines lend a parallels knob it does not have.
    hidesControls: ["machineParallel"],
  },
  HyperSpacetimeTransformer: {
    // speedBonus 1 / fusion coil tier (1 to 6); 256 parallels; perfect with tier 2 cooling;
    // the Energy Sustainment Matrix (1 to 6) caps recipe EU/t at V[UHV + matrix - 1].
    aliases: ["Hyper Spacetime Transformer"],
    speed: (c) => c.value(SPACETIME_FUSION_COIL),
    parallels: 256,
    overclock: (c) => (c.tier(SPACETIME_COOLING) === 1 ? OVERCLOCK.perfect() : OVERCLOCK.normal()),
    controls: [
      countControl(SPACETIME_FUSION_COIL, msg("Fusion Coil Tier"), [1, 2, 3, 4, 5, 6]),
      choiceControl(SPACETIME_COOLING, msg("Cooling"), ["Tier 1 Cooling Casing", "Tier 2 Cooling Casing"]),
      countControl(SPACETIME_MATRIX, msg("Energy Matrix Tier"), [1, 2, 3, 4, 5, 6]),
    ],
    recipeGate: (c) =>
      (c.recipeVoltageTier ?? 0) > 8 + c.value(SPACETIME_MATRIX)
        ? t("This recipe needs a higher Energy Sustainment Matrix tier.")
        : undefined,
  },
  "Hyper Thermal Convector": {
    // No energy hatch: 20-tick recipes at 0 EU/t, unlimited parallels, run up to 128 (heat
    // exchange) or 16 (cooling) times a cycle; inputs are the only limit.
    aliases: ["Rapid Cooling Down", "Rapid Heat Exchange"],
    parallels: TST_UNLIMITED_PARALLELS,
    overclock: OVERCLOCK.none(),
  },
  "PULSAR - Incompact Cyclotron": {
    // TST_IncompactCyclotron: speedBonus 0.5, EU 1.6, 256 parallels, normal overclocks.
    speed: 2,
    power: 1.6,
    parallels: 256,
    overclock: OVERCLOCK.normal(),
  },
  "Indistinct Tentacle": {
    // Hatch mode (TST_IndistinctTentacle): assembly line 1x, component assembly line 2x,
    // assembler and precise assembler 4x; 256 parallels; perfect when the component casing
    // (meta 0 = LV) is above the recipe's tier. validateRecipe: recipe tier at most casing
    // meta + 2, and a component assembly line recipe's casing tier at most meta + 1.
    speed: (c) => (c.recipeMap === "Component Assembly Line" ? 2 : c.recipeMap === "Mega Assembly Line" ? 1 : 4),
    parallels: 256,
    overclock: (c) =>
      (c.recipeVoltageTier ?? 0) <= c.tier(TENTACLE_CASING) ? OVERCLOCK.perfect() : OVERCLOCK.normal(),
    controls: [
      choiceControl(TENTACLE_CASING, msg("Component Casing"), PHOTON_UPGRADE_TIERS.map((tier) => `${tier} Casing`)),
    ],
    recipeGate: (c) => {
      if ((c.recipeVoltageTier ?? 0) > c.tier(TENTACLE_CASING) + 2) {
        return t("This recipe needs a component casing at most one tier below it.");
      }
      return c.recipeMap === "Component Assembly Line" && (c.recipeSpecialValue ?? 0) > c.tier(TENTACLE_CASING) + 1
        ? t("This recipe needs a higher component casing tier.")
        : undefined;
    },
    // The precise assembler map's own machine lends its casing and parallel knobs.
    hidesControls: ["parallel-precise-casing-tier", "machineParallel", "preciseCasing"],
    note: msg("With energy hatches, glass at least their tier. Wireless mode runs fixed batches not shown here."),
  },
  "Mass Fabricator : Genesis": {
    // 1 + the sum of its parallel controllers (any number of them); perfect overclocks.
    parallels: (c) => c.value(GENESIS_PARALLEL),
    overclock: OVERCLOCK.perfect(),
    controls: [
      countControl(GENESIS_PARALLEL, msg("Parallels"), [1, 9, 129, 2049, 32769, 524289, 8388609, 134217729]),
    ],
  },

  // ---- GT Not Leisure steam multiblocks (see gtnl-steam.ts) ----
  // largeSteam(bronze parallels, steel parallels, EU factor, duration divisor,
  // [bronze, steel] getTierRecipes()), each from its class's four overrides.
  // The Large Steam Alloy Smelter is left out: Twist Space Technology has a
  // machine of the same name, and the TST + GTNL pack merges the two.
  "Large Steam Bender": largeSteam(8, 16, 0.95, 1.05, [2, 2]),
  "Large Steam Centrifuge": largeSteam(16, 32, 1, 1.43, [2, 2]),
  "Large Steam Chemical Bath": largeSteam(16, 32, 0.8, 1.25, [6, 6]),
  "Large Steam Circuit Assembler": largeSteam(16, 16, 1.25, 1.11, [1, 3]),
  "Large Steam Compressor": largeSteam(16, 32, 0.8, 2.0, [2, 2], {
    note: msg("Refuses superdense plates and other recipes for the heated or black hole compressor; the recipe data does not mark them."),
  }),
  "Large Steam Crusher": largeSteam(128, 256, 0.8, 10.0, [2, 3]),
  "Large Steam Cutting": largeSteam(8, 16, 0.95, 1.11, [2, 2]),
  "Large Steam Extractor": largeSteam(16, 32, 0.9, 1.33, [2, 2]),
  "Large Steam Extruder": largeSteam(8, 16, 0.95, 1.11, [2, 2]),
  "Large Steam Forming Press": largeSteam(16, 32, 0.9, 1.25, [1, 2]),
  "Large Steam Forging Hammer": largeSteam(32, 48, 0.75, 1.33, [2, 2]),
  "Large Steam Lathe": largeSteam(8, 16, 0.95, 1.11, [2, 2]),
  // Ore washing and the simple washer pool run the same numbers.
  "Large Steam Ore Washer": largeSteam(32, 64, 0.6, 20.0, [2, 2]),
  "Large Steam Sifter": largeSteam(16, 32, 0.8, 1.33, [3, 3]),
  "Large Steam Thermal Centrifuge": largeSteam(32, 64, 0.8, 4.0, [3, 3]),
  "Large Steam Wiremill": largeSteam(4, 8, 0.85, 1.11, [2, 2]),
  // A Stainless Steel Gear in the controller (enableHVRecipe) raises the
  // recipe tier, EU and steel parallels and takes 0.25 off the duration.
  "Large Steam Mixer": gtnlSteam({
    parallels: (m, c) => (m === 2 ? (c.tier(GTNL_CONTROLLER_ITEM) === 1 ? 32 : 16) : 8),
    eu: (base, m, c) => base * (m + c.tier(GTNL_CONTROLLER_ITEM)),
    duration: (base, m, c) => (1 / 0.67 / m - (c.tier(GTNL_CONTROLLER_ITEM) === 1 ? 0.25 : 0)) * base,
    tierRecipes: (m, c) => m + c.tier(GTNL_CONTROLLER_ITEM),
    controls: [choiceControl(GTNL_CONTROLLER_ITEM, msg("Controller"), [msg("Empty"), "Stainless Steel Gear"])],
    note: msg("The gear's effect is shared by every Large Steam Mixer in the world: the last one to check its controller sets it for all."),
  }),
  // LargeSteamFurnace replaces checkProcessing: every run is GT's 64-tick
  // smelt over 2^oc, whatever the build, and it burns
  // VP[getTier(4 x parallels)] x 4^oc for the whole machine.
  "Large Steam Furnace": {
    overclock: OVERCLOCK.none(),
    parallels: (c) => (c.tier(STEAM_PRESSURE) === 1 ? 256 : 128),
    quantiseDuration: (_duration, c) => Math.trunc(64 / 2 ** gtnlSteamOcCount(c.value(GTNL_STEAM_OC))),
    steamPerTick: (c) =>
      GT_VP[gtTier(Math.ceil(4 * (c.tier(STEAM_PRESSURE) === 1 ? 256 : 128)))] *
      4 ** gtnlSteamOcCount(c.value(GTNL_STEAM_OC)),
    controls: [GTNL_STEAM_BUILD_CONTROL, GTNL_STEAM_OC_CONTROL],
  },
  // MegaSteamCompressor never caps its overclocks, so on top of the player's
  // count it overclocks normally at V[4] (EV), 256 parallels, no amperage
  // overclocking. tierMachine is never set and nothing reads it.
  "Steam Supercompressor": (() => {
    const voltage = GT_V[4];
    const oc = (c: MachineContext) => gtnlSteamOcCount(c.value(GTNL_STEAM_OC));
    const steps = (c: MachineContext) =>
      gtnlSteamOverclocks(voltage, c.recipeEuT ?? 0, gtnlSteamBaseEuDiscount(oc(c)), 256);
    // calculateMultiplierUnderOneTick counts voltage tiers only, with GT's
    // integer log4ceil(recipeEUt / 8).
    const voltageTiersAbove = (c: MachineContext) =>
      4 - Math.max(Math.ceil(Math.log2(Math.max(1, Math.floor((c.recipeEuT ?? 0) / 8))) / 2), 1);
    return {
      overclock: OVERCLOCK.none(),
      parallels: 256,
      durationModifier: (c: MachineContext) => gtnlSteamBaseDurationModifier(oc(c)) / 2 ** steps(c),
      power: (c: MachineContext) => gtnlSteamBaseEuDiscount(oc(c)) * 4 ** steps(c),
      recipeGate: (c: MachineContext) => steamVoltageGate(c, 4),
      quantiseDuration: (duration: number, c: MachineContext) =>
        gtnlSteamTicks(duration, {
          subTickDuration: duration * 2 ** steps(c),
          overclocks: Math.max(0, voltageTiersAbove(c)),
          parallels: 256,
          voltage,
          recipeEuT: c.recipeEuT ?? 0,
        }),
      controls: [GTNL_STEAM_OC_CONTROL],
    } satisfies MachineBehaviour;
  })(),
  // Its own map at V[9], plus assembler recipes up to MV, or HV with an HV
  // Assembler in the controller (findRecipeMatches).
  "Steam Manufacturer": gtnlSteam({
    tiered: false,
    parallels: () => 4,
    eu: (base) => base,
    duration: (base) => base / 2.0,
    tierRecipes: () => 9,
    gate: (c) =>
      c.recipeMap === "Assembler" ? steamVoltageGate(c, c.tier(GTNL_CONTROLLER_ITEM) === 1 ? 3 : 2) : undefined,
    controls: [choiceControl(GTNL_CONTROLLER_ITEM, msg("Controller"), [msg("Empty"), "HV Assembler"])],
  }),
  "Steam Woodcutter": gtnlSteam({
    tiered: false,
    parallels: () => 1,
    eu: (base) => base,
    duration: (base) => base,
    tierRecipes: () => 14,
  }),
  // The GTNL maps one machine runs, named after their machine by
  // ADDON_MAP_MACHINES (addon-map-machines.ts). Classes that override none of the four
  // run the base: 1 parallel (MTEMultiBlockBase), 4^oc EU, 1 / 2^oc duration.
  "Steam Carpenter": gtnlSteam({ tiered: false, parallels: () => 1, eu: (b) => b, duration: (b) => b, tierRecipes: () => 14 }),
  "Perfect Steam Progenitor": gtnlSteam({ tiered: false, parallels: () => 1, eu: (b) => b, duration: (b) => b, tierRecipes: () => 14 }),
  "Steam Stone Superheater": gtnlSteam({ tiered: false, parallels: () => 4, eu: (b) => b, duration: (b) => b, tierRecipes: () => 14 }),
  "Steam Extractinator": gtnlSteam({ tiered: false, parallels: () => 4, eu: (b) => b, duration: (b) => b, tierRecipes: () => 14 }),
  "Steam Cracker": largeSteam(8, 16, 1, 1, [14, 14]),
  // SteamRockBreaker replaces the base: 1.25 x tierMachine x 4^oc EU and
  // 1.6 / tierMachine / 2^oc duration, GT's steam multiblock numbers.
  "Steam Rock Breaker": gtnlSteam({
    parallels: () => 8,
    eu: (base, m) => 1.25 * m * base,
    duration: (base, m) => (1.6 / m) * base,
    tierRecipes: () => 14,
  }),
  "Updraft Kiln": { ...largeSteam(8, 16, 1, 1, [1, 2]), burnsSteam: true },
  "Infernal Coke Oven": {
    ...gtnlSteam({
      tiered: false,
      maxOverclocks: 1,
      parallels: () => 16,
      eu: (b) => b,
      duration: (b, _m, c) => b / (c.tier(INFERNAL_SPEEDUP) === 1 ? INFERNAL_FULL_SPEEDUP : 1),
      tierRecipes: () => 4,
      controls: [choiceControl(INFERNAL_SPEEDUP, msg("Speed-up"), [msg("Cold"), msg("Full")], 1)],
      note: msg("Speeds up while it runs, 0.05x every 5 seconds, to 10x after 15 minutes, and keeps it."),
    }),
    burnsSteam: true,
  },
  "Hyper Pressure Reactor": {
    ...gtnlSteam({
      tiered: false,
      parallels: () => 1,
      eu: (b) => b,
      duration: (b) => b,
      tierRecipes: () => 14,
      note: msg("Refuses the recipes that need the compact reactor; the recipe data does not mark them."),
    }),
    burnsSteam: true,
  },
  "Compact Hyper Pressure Reactor": {
    ...gtnlSteam({ tiered: false, parallels: () => 256, eu: (b) => b, duration: (b) => b, tierRecipes: () => 14 }),
    burnsSteam: true,
  },
  // Six layers, one fluid output each (addFluidOutputs): the rest are voided.
  "Primitive Distillation Tower": {
    ...gtnlSteam({
      tiered: false,
      parallels: () => 8,
      eu: (b) => b * 0.75,
      duration: (b) => b / 0.8,
      tierRecipes: () => 3,
      note: msg("Six layers: fluid outputs past the sixth are voided."),
    }),
    burnsSteam: true,
    outputMultiplier: (output, c) =>
      output.kind !== "fluid" ||
      (c.recipe?.outputs ?? [])
        .filter((entry) => entry.kind === "fluid")
        .findIndex((entry) => entry === output || entry.id === output.id) < 6
        ? 1
        : 0,
  },
  // GTNL's ElectricBlastFurnace (structuralReconstructionPlan): heat
  // overclocks and discount, 0.75 x 0.95^coil tier EU, 1 / 1.25 duration,
  // 2 parallels per summed-voltage tier plus 2 per coil tier (cupronickel 1),
  // and +100 K per tier of getMaxInputEu() above MV.
  "Electric Industrial Blast Furnace": {
    overclock: HEAT_OVERCLOCK,
    parallelsPayFullEu: true,
    heat: { voltageBonus: true, voltageBonusFromTotalPower: true },
    durationModifier: 1.0 / 1.25,
    power: (c) => 0.75 * Math.pow(0.95, c.tier(COIL)),
    parallels: (c) => Math.max(1, c.voltageTier * 2 + (c.tier(COIL) + 1) * 2),
  },

  // ---- GT Not Leisure coil machines ----
  // WirelessEnergyMultiMachineBase subclasses (gtnlWireless): a coil factor on
  // duration, or on duration and EU.
  "Chemical Complex": gtnlWireless({ duration: 0.85 }),
  "Crystal Builder": gtnlWireless({ duration: 0.85 }),
  "Dissolution Core": gtnlWireless({ duration: 0.85 }),
  "Extreme Electric Furnace": gtnlWireless({ duration: 0.85 }),
  "Gemini Containment System": gtnlWireless({ duration: 0.85 }),
  "Giant Electrochemical Workstation": gtnlWireless({ duration: 0.85 }),
  "Heavy Rolling": gtnlWireless({ duration: 0.85 }),
  "Mega Brewer": gtnlWireless({ duration: 0.85 }),
  "Mega Wiremill": gtnlWireless({ duration: 0.85 }),
  "Molten Core": gtnlWireless({ duration: 0.85 }),
  "Magnetic Energy Reaction Furnace": gtnlWireless({ both: 0.8 }),
  "Phase Change Cube": gtnlWireless({ both: 0.8 }),
  // Its getHeatOC and getMachineHeat never reach the wireless base's calculator.
  "Mega Vacuum Drying Furnace": gtnlWireless(),
  // Glass cuts EU and duration 5% a tier; coils add 10% fluid output per two
  // tiers (items truncate back to their own amount).
  "Cracker Hub": gtnlWireless(
    {},
    {
      power: (c) => ((c.tier(GTNL_WIRELESS_CHIP) === 1 ? 0.4 : 0.6) - gtnlParallelTier(c) / 50.0) * Math.pow(0.95, gtnlGlassTier(c)),
      durationModifier: (c) =>
        (1.0 / (c.tier(GTNL_WIRELESS_CHIP) === 1 ? 10.0 : 5.0)) * Math.pow(0.75, gtnlParallelTier(c)) * Math.pow(0.95, gtnlGlassTier(c)),
      outputMultiplier: (output, c) => (output.kind === "fluid" ? 1 + Math.floor((c.tier(COIL) + 1) / 2.0) * 0.1 : 1),
      controls: [GTNL_PARALLEL_CONTROLLER_CONTROL, GTNL_WIRELESS_CHIP_CONTROL, HEATING_COIL_CONTROL, GTNL_GLASS_CONTROL],
    },
  ),
  // GTMMultiMachineBase subclasses: V[highest hatch] with GT's amps, one tier skip.
  "Large Alloy Smelter": {
    overclock: OVERCLOCK.normal(),
    parallelsPayFullEu: true,
    parallels: gtnlGtmParallels,
    power: (c) => 0.8 - gtnlParallelTier(c) / 50.0 - c.tier(COIL) / 50.0,
    durationModifier: (c) => 1 / 1.67 - Math.max(0, gtnlParallelTier(c) - 1) / 50.0 - c.tier(COIL) / 50.0,
    controls: [GTNL_PARALLEL_CONTROLLER_CONTROL, HEATING_COIL_CONTROL],
    hidesControls: ["machineParallel", "voltageParallel"],
  },
  "Large Pyrolysis Oven": {
    overclock: OVERCLOCK.normal(),
    parallelsPayFullEu: true,
    parallels: gtnlGtmParallels,
    power: (c) => 0.8 - gtnlParallelTier(c) / 50.0,
    durationModifier: (c) => 1 / 1.67 - Math.max(0, gtnlParallelTier(c) - 1) / 50.0,
    controls: [GTNL_PARALLEL_CONTROLLER_CONTROL],
    hidesControls: ["machineParallel", "voltageParallel", "heatingCoil", "cokeOvenCasing", "cokeOvenSlices"],
    note: msg("Its coils are only part of the structure."),
  },
  "Fuel Refining Complex": {
    overclock: OVERCLOCK.normal(),
    parallelsPayFullEu: true,
    parallels: gtnlGtmParallels,
    power: (c) => 1 - gtnlParallelTier(c) / 50.0,
    durationModifier: (c) => 1 - Math.max(0, gtnlParallelTier(c) - 1) / 50.0,
    controls: [GTNL_PARALLEL_CONTROLLER_CONTROL, { ...HEATING_COIL_CONTROL, minimumHeatFromSpecialValue: true }],
    hidesControls: ["machineParallel", "voltageParallel"],
    note: msg("Refuses the recipes that need field restriction coils (the Atomic Energy Excitation Plant runs them); the recipe data does not mark them."),
  },
  // Coil heat only, perfect overclocks with heat steps and the heat discount,
  // getMaxInputEu() at one amp.
  "Atomic Energy Excitation Plant": {
    overclock: HEAT_OVERCLOCK,
    heat: { perfect: () => true },
    fullPowerPool: true,
    parallelsPayFullEu: true,
    parallels: gtnlGtmParallels,
    power: (c) => (0.8 - gtnlParallelTier(c) / 50.0) * Math.pow(0.95, c.tier(COIL)),
    durationModifier: (c) => 1 / 1.67 - Math.max(0, gtnlParallelTier(c) - 1) / 50.0,
    controls: [GTNL_PARALLEL_CONTROLLER_CONTROL, { ...HEATING_COIL_CONTROL, minimumHeatFromSpecialValue: true }],
    hidesControls: ["machineParallel", "voltageParallel"],
    note: msg("Some recipes need field restriction coils of a given tier; the recipe data does not mark them."),
  },
  // Runs below the recipe's heat too, without heat bonuses. Its duration bonus
  // from the controller is a tenth as strong in vacuum furnace and dehydrator modes.
  "Vacuum Drying Furnace": {
    overclock: HEAT_OVERCLOCK,
    heat: { voltageBonus: true, voltageBonusFromTotalPower: true },
    parallelsPayFullEu: true,
    parallels: gtnlGtmParallels,
    power: (c) => 0.6 - gtnlParallelTier(c) / 50.0,
    durationModifier: (c) =>
      1 / 2.5 -
      (Math.max(0, gtnlParallelTier(c) - 1) / 50.0) *
        (c.recipeMap === "Cold Trap" || c.recipeMap === "Nuclear Salt Processing Plant" ? 1 : 0.1),
    controls: [GTNL_PARALLEL_CONTROLLER_CONTROL, HEATING_COIL_CONTROL],
    hidesControls: ["machineParallel", "voltageParallel"],
  },
  // Perfect from a UEV controller; an LV controller's 4 << -2 overflows to one parallel.
  "Mega Industrial Blast Furnace": {
    overclock: HEAT_OVERCLOCK,
    heat: { voltageBonus: true, voltageBonusFromTotalPower: true, perfect: (c) => gtnlParallelTier(c) >= 10 },
    unlimitedTierSkip: true,
    fullPowerPool: true,
    parallelsPayFullEu: true,
    parallels: (c) => {
      const tier = gtnlParallelTier(c);
      return tier === 0 ? 8 : tier === 1 ? 1 : 4 * 4 ** (tier - 2);
    },
    power: (c) => 0.8 - gtnlParallelTier(c) / 50.0,
    durationModifier: (c) => Math.max(0.005, 1.0 / 5.0 - Math.max(0, gtnlParallelTier(c) - 1) / 50.0),
    controls: [GTNL_PARALLEL_CONTROLLER_CONTROL],
    hidesControls: ["machineParallel", "voltageParallel"],
  },
  // Heat from the summed hatch voltage; the 0.70 EU discount its tooltip shows
  // is never handed to the calculator.
  "Blaze Blast Furnace": {
    overclock: HEAT_OVERCLOCK,
    heat: { voltageBonus: true },
    parallels: (c) => 32 * (c.tier(GTNL_CONTROLLER_ITEM) === 1 ? 4 : 1),
    durationModifier: 1.0 / 4.0,
    controls: [choiceControl(GTNL_CONTROLLER_ITEM, msg("Controller"), [msg("Empty"), "Blaze Cube"])],
    hidesControls: ["machineParallel", "voltageParallel"],
    note: msg("Burns molten Blaze, which the planner does not show."),
  },
  // Perfect overclocks; coils only set heat its perfect steps already beat.
  // Glass doubles each output stack with a 2 x glass tier in 101 chance.
  "Industrial Alloy Blast Smelter": {
    overclock: OVERCLOCK.perfect(),
    unlimitedTierSkip: true,
    fullPowerPool: true,
    parallelsPayFullEu: true,
    parallels: gtnlGtmParallels,
    power: (c) => Math.max(0.005, 0.8 - gtnlParallelTier(c) / 50.0),
    durationModifier: (c) => Math.max(0.005, 1.0 / 2.0 - Math.max(0, gtnlParallelTier(c) - 1) / 50.0),
    outputMultiplier: (_output, c) => 1 + Math.min(101, Math.max(0, 2 * gtnlGlassTier(c))) / 101,
    controls: [GTNL_PARALLEL_CONTROLLER_CONTROL, GTNL_GLASS_CONTROL],
    hidesControls: ["machineParallel", "voltageParallel", "heatingCoil"],
  },

  // TST_SwelegfyrBlastFurnace (Twist Space Technology 0.8.0, Config.java
  // defaults): 4096 parallels (256 passive), duration x 1 / 3.9f, heat steps on
  // its own heat with 0.9^(excess / 900) EU instead of the 5% discount. Its heat
  // drifts while it runs, so the knob picks the coils' heat or its maximum.
  "Swelegfyr Blast Furnace": {
    overclock: HEAT_OVERCLOCK,
    heat: { machineHeat: swelegfyrHeat, discount: false },
    parallels: (c) => (c.tier(SWELEGFYR_MODE) === 1 ? 256 : 4096),
    durationModifier: Math.fround(1 / Math.fround(3.9)),
    power: (c) =>
      Math.fround(
        Math.pow(
          0.9,
          Math.floor(Math.max(swelegfyrHeat(1801 + 900 * c.tier(COIL), c.settings ?? {}) - (c.recipeSpecialValue ?? 0), 0) / 900),
        ),
      ),
    recipeGate: (c) => {
      const voltageHeat = 100 * Math.max(c.voltageTier - 2, 0);
      return (c.recipeSpecialValue ?? 0) > 1801 + 900 * c.tier(COIL) + voltageHeat
        ? { key: msg("This recipe needs coils of at least {heat} K."), vars: { heat: (c.recipeSpecialValue ?? 0) - voltageHeat } }
        : undefined;
    },
    controls: [HEATING_COIL_CONTROL, SWELEGFYR_MODE_CONTROL, SWELEGFYR_HEAT_CONTROL],
    note: msg("Burns Pyrotheum, which the planner does not show. Its heat climbs toward the maximum in passive mode and falls back to the coils' heat otherwise."),
  },
};

const BY_NAME = new Map<string, MachineBehaviour>();
/** Names two entries both claim; the later one would silently win. */
const NAME_COLLISIONS: string[] = [];
for (const [name, behaviour] of Object.entries(MACHINES)) {
  for (const label of [name, ...(behaviour.aliases ?? [])]) {
    const key = normalizeMachineName(label);
    const existing = BY_NAME.get(key);
    if (existing && existing !== behaviour) NAME_COLLISIONS.push(label);
    BY_NAME.set(key, behaviour);
  }
}

/** Table names or aliases claimed by two different entries (should be none). */
export function machineTableNameCollisions(): string[] {
  return [...NAME_COLLISIONS];
}

export function getMachineBehaviour(machineType: string | undefined): MachineBehaviour | undefined {
  return machineType ? BY_NAME.get(normalizeMachineName(machineType)) : undefined;
}

/**
 * True when the table states this machine's speed or power itself. The dataset
 * pipeline bakes its scraped multipliers into each handler's own
 * durationTicks/eut (a Volcanus handler carries the EBF recipe pre-multiplied
 * by x0.8 duration and x0.9 EU), so for machines the table covers those baked
 * stats must be ignored or the bonus applies twice: the table's coefficients
 * are stated against the recipe map's base numbers. Entries without speed or
 * power keep their handler stats; where a handler carries none at all the
 * table says so outright (`runsGtFurnaceRecipe`, the Multi Smelter).
 */
export function machineTableSeedsFromBase(machineType: string | undefined): boolean {
  const behaviour = getMachineBehaviour(machineType);
  return (
    behaviour !== undefined &&
    (behaviour.speed !== undefined || behaviour.durationModifier !== undefined || behaviour.power !== undefined)
  );
}

/** Config knobs this machine contributes on top of whatever the dataset carries. */
export function getMachineTableControls(
  machineType: string | undefined,
  recipe?: Partial<Recipe>,
): MachineConfigControl[] {
  const behaviour = getMachineBehaviour(machineType);
  if (behaviour?.controlsFor && recipe) return behaviour.controlsFor(recipe);
  return behaviour?.controls ?? [];
}

/** Dataset control ids this machine does not actually have. */
export function getMachineHiddenControlIds(machineType: string | undefined): string[] {
  return getMachineBehaviour(machineType)?.hidesControls ?? [];
}

/** Resolves the overclock rule, which for the heat machines depends on the recipe. */
export function resolveOverclockSpec(
  behaviour: MachineBehaviour | undefined,
  ctx: MachineContext,
): OverclockSpec | undefined {
  if (!behaviour) {
    return undefined;
  }
  return typeof behaviour.overclock === "function" ? behaviour.overclock(ctx) : behaviour.overclock;
}

/** Every machine name the table answers to, for coverage reporting in tests. */
export function machineTableNames(): string[] {
  return Object.keys(MACHINES);
}

/**
 * Every real dataset resource a table-declared control puts on a card (coil
 * blocks, casings). The catalog ships these in its machine-config resource
 * index so the client can swap the labelled-slot fallback for the block's own
 * icon; `factoryflow:` ids are synthetic and have no texture to find.
 */
export function machineTableControlResourceIds(): Set<string> {
  const ids = new Set<string>();
  for (const behaviour of Object.values(MACHINES)) {
    for (const control of behaviour.controls ?? []) {
      for (const tier of control.tiers) {
        if (!tier.resource.id.startsWith("factoryflow:")) {
          ids.add(tier.resource.id);
        }
      }
    }
  }
  return ids;
}

export function normalizeMachineName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9^]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
