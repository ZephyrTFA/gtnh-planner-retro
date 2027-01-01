import { POWER_EU_RESOURCE } from "@/lib/power/power-recipe";
import { getPowerSource } from "@/lib/power/registry";
import type { PowerSelectSetting } from "@/lib/power/types";
import { applyRecipeInputOverrides } from "@/lib/model/recipe-input-overrides";
import { applyMachineHandlerToRecipe } from "@/lib/model/recipe-rules";
import { getChanceMultiplier } from "@/lib/model/resources";
import {
  GT_VOLTAGE_TIERS,
  getVoltageTierForEuT,
  getVoltageTierIndex,
  isVoltageTierName,
} from "@/lib/model/tiers";
import {
  TICKS_PER_SECOND,
  type FactoryNode,
  type FactoryProject,
  type MachineTier,
  type NodeThroughputResult,
  type Recipe,
} from "@/lib/model/types";
import { getEffectiveVoltageOrdinal, getNodeRunTier, isMultiblockRecipe } from "./power";
import { getMachineOutputMultiplier, getMachineParallelMultiplier } from "./machine-effects";
import { getOverclockedRecipeStats, type OverclockedRecipeStats } from "./overclock";
import { hasCardPowerReport } from "./power-report";
import {
  getRuntimeCalculationOutputs,
  selectRuntimeCalculationVariant,
} from "./runtime-calculation";

type EuPowerStats = Pick<OverclockedRecipeStats, "eut" | "durationTicks">;

/**
 * Adds the optional EU input a machine can take from a generator. The input is
 * synthesized rather than stored in the dataset: an unwired machine keeps its
 * ordinary hatch power, and a wired machine gets an ordinary conservation row.
 */
export function withEuPowerInput<T extends Pick<Recipe, "inputs" | "outputs">>(
  recipe: T,
  node: FactoryNode,
  stats?: EuPowerStats,
): T {
  const fullRecipe = recipe as unknown as Recipe;
  if (
    fullRecipe.power ||
    fullRecipe.inputs.some((input) => input.kind === "power" && input.id === "eu") ||
    !hasCardPowerReport(fullRecipe, node)
  ) {
    return recipe;
  }
  const powerStats = stats ?? getOverclockedRecipeStats(fullRecipe, node);
  const amount = Math.abs(powerStats.eut) * powerStats.durationTicks;
  if (!Number.isFinite(amount) || amount <= 0) {
    return recipe;
  }
  return {
    ...recipe,
    inputs: [...recipe.inputs, { ...POWER_EU_RESOURCE, amount, optional: true }],
  };
}

type EuVoltageTier = Exclude<MachineTier, "DEMO">;

function configuredPowerVoltageTier(recipe: Recipe, node: FactoryNode): EuVoltageTier | undefined {
  if (!recipe.power) return undefined;
  const source = getPowerSource(recipe.power.sourceId);
  if (!source) return undefined;
  const setting = source.settings.find(
    (entry): entry is PowerSelectSetting => entry.type === "select" && entry.id === "tier",
  );
  const configured = node.machineConfigTiers?.tier;
  const tier = setting
    ? configured && setting.options.some((option) => option.key === configured)
      ? configured
      : setting.defaultKey
    : source.unlock;
  return isVoltageTierName(tier) ? tier : undefined;
}

function outputVoltageTier(recipe: Recipe): EuVoltageTier | undefined {
  const output = recipe.outputs.find((entry) => entry.kind === "power" && entry.id === "eu");
  if (!output || !(output.amount > 0)) return undefined;
  return getVoltageTierForEuT(output.amount / TICKS_PER_SECOND);
}

function effectiveVoltageTier(recipe: Recipe, node: FactoryNode): EuVoltageTier {
  const runTier = getNodeRunTier(recipe, node);
  if (!isMultiblockRecipe(recipe)) return runTier;
  const ordinal = getEffectiveVoltageOrdinal(recipe, node, runTier);
  return GT_VOLTAGE_TIERS[ordinal]?.tier ?? runTier;
}

function higherVoltageTier(left: EuVoltageTier, right: EuVoltageTier): EuVoltageTier {
  return getVoltageTierIndex(left) >= getVoltageTierIndex(right) ? left : right;
}

/** The voltage a generator presents on its EU output. */
export function getEuSourceVoltageTier(
  recipe: Recipe,
  node: FactoryNode,
): EuVoltageTier | undefined {
  const effectiveRecipe = applyMachineHandlerToRecipe(recipe, node);
  const configured = configuredPowerVoltageTier(recipe, node);
  if (configured) {
    return isMultiblockRecipe(effectiveRecipe)
      ? higherVoltageTier(configured, effectiveVoltageTier(effectiveRecipe, node))
      : configured;
  }
  return outputVoltageTier(effectiveRecipe) ?? effectiveVoltageTier(effectiveRecipe, node);
}

/** The voltage a machine accepts, including the sum of its energy hatches. */
export function getEuTargetVoltageTier(recipe: Recipe, node: FactoryNode): EuVoltageTier {
  return effectiveVoltageTier(applyMachineHandlerToRecipe(recipe, node), node);
}

/**
 * EU flows downhill in voltage: a lower tier may feed a higher tier machine,
 * while a higher tier generator cannot feed a lower tier one. Multiblock
 * targets use summed hatch voltage, so several lower tier hatches can qualify.
 */
export function isEuWireVoltageCompatible(
  project: FactoryProject,
  sourceNode: FactoryNode | undefined,
  targetNode: FactoryNode | undefined,
): boolean {
  if (!sourceNode || !targetNode) return true;
  const sourceRecipe = project.recipes.find((recipe) => recipe.id === sourceNode.recipeId);
  const targetRecipe = project.recipes.find((recipe) => recipe.id === targetNode.recipeId);
  if (!sourceRecipe || !targetRecipe) return true;
  const sourceTier = getEuSourceVoltageTier(sourceRecipe, sourceNode);
  if (!sourceTier) return true;
  const targetTier = getEuTargetVoltageTier(targetRecipe, targetNode);
  return getVoltageTierIndex(sourceTier) <= getVoltageTierIndex(targetTier);
}

const powerNodeCache = new WeakMap<FactoryProject, Map<string, FactoryNode>>();

/**
 * A temporary node for a machine with an EU wire. The incoming generators'
 * nameplate output becomes the same typed EU/t budget the hatch controls
 * already understand, so voltage-tier and amperage rules stay in one place.
 * Solve mode leaves the node alone: its generator counts are the unknowns.
 */
export function getEuPowerNode(project: FactoryProject, node: FactoryNode): FactoryNode {
  if (project.solveMode) {
    return node;
  }
  let cache = powerNodeCache.get(project);
  if (!cache) {
    cache = new Map();
    powerNodeCache.set(project, cache);
  }
  const cached = cache.get(node.id);
  if (cached) {
    return cached;
  }
  const recipe = project.recipes.find((entry) => entry.id === node.recipeId);
  const wired = project.edges.some(
    (edge) => edge.target === node.id && edge.resourceKind === "power" && edge.resourceId === "eu",
  );
  if (recipe?.power || !wired) {
    cache.set(node.id, node);
    return node;
  }
  const supplyPerSecond = getEuWireSupplyPerSecond(project, node.id);
  // A drawer is an unlimited supply, not a bigger energy hatch. Keep the
  // machine's built power settings instead of turning infinity into a MAX-tier
  // budget that overclocks every recipe.
  if (!Number.isFinite(supplyPerSecond)) {
    cache.set(node.id, node);
    return node;
  }
  const powered: FactoryNode = {
    ...node,
    hatchVoltageTier: undefined,
    hatchAmps: undefined,
    powerInputMode: undefined,
    powerEuT: supplyPerSecond / TICKS_PER_SECOND,
  };
  cache.set(node.id, powered);
  return powered;
}

/** Nameplate EU/s arriving on one machine's EU wires. */
export function getEuWireSupplyPerSecond(
  project: FactoryProject,
  nodeId: string,
  results?: Record<string, NodeThroughputResult>,
): number {
  let supply = 0;
  for (const edge of project.edges) {
    if (edge.target !== nodeId || edge.resourceKind !== "power" || edge.resourceId !== "eu") {
      continue;
    }
    if ((project.storages ?? []).some((storage) => storage.id === edge.source)) {
      return Number.POSITIVE_INFINITY;
    }
    const sourceNode = project.nodes.find((node) => node.id === edge.source);
    if (!sourceNode || sourceNode.enabled === false) {
      continue;
    }
    const targetNode = project.nodes.find((node) => node.id === nodeId);
    if (targetNode && !isEuWireVoltageCompatible(project, sourceNode, targetNode)) {
      continue;
    }
    const resultFlow = results?.[sourceNode.id]?.outputs["power:eu"];
    if (resultFlow) {
      supply += resultFlow.amountPerSecond;
      continue;
    }
    const sourceRecipe = project.recipes.find((recipe) => recipe.id === sourceNode.recipeId);
    if (sourceRecipe) {
      supply += nameplateEuOutputPerSecond(sourceRecipe, sourceNode);
    }
  }
  return supply;
}

function nameplateEuOutputPerSecond(recipe: Recipe, node: FactoryNode): number {
  const nodeRecipe = applyRecipeInputOverrides(recipe, node);
  const effectiveRecipe = applyMachineHandlerToRecipe(nodeRecipe, node);
  const stats = getOverclockedRecipeStats(nodeRecipe, node);
  const runtimeVariant = selectRuntimeCalculationVariant(effectiveRecipe, node);
  const parallel = runtimeVariant?.parallel ?? getMachineParallelMultiplier(effectiveRecipe, node);
  const operationRatePerSecond =
    (node.machineCount * node.parallel * parallel * TICKS_PER_SECOND) / stats.durationTicks;
  const runtimeOutputs = getRuntimeCalculationOutputs(effectiveRecipe, node);
  const outputs = runtimeOutputs ?? effectiveRecipe.outputs;
  let outputPerSecond = 0;
  for (const output of outputs) {
    if (output.kind !== "power" || output.id !== "eu") {
      continue;
    }
    outputPerSecond +=
      output.amount *
      getChanceMultiplier(effectiveRecipe, output) *
      (runtimeOutputs ? 1 : getMachineOutputMultiplier(effectiveRecipe, node, output, stats.tier)) *
      operationRatePerSecond;
  }
  return outputPerSecond;
}
