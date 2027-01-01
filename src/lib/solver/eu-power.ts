import { POWER_EU_RESOURCE } from "@/lib/power/power-recipe";
import { applyRecipeInputOverrides } from "@/lib/model/recipe-input-overrides";
import { applyMachineHandlerToRecipe } from "@/lib/model/recipe-rules";
import { getChanceMultiplier } from "@/lib/model/resources";
import {
  TICKS_PER_SECOND,
  type FactoryNode,
  type FactoryProject,
  type NodeThroughputResult,
  type Recipe,
} from "@/lib/model/types";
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
  const powered: FactoryNode = {
    ...node,
    hatchVoltageTier: undefined,
    hatchAmps: undefined,
    powerInputMode: undefined,
    powerEuT: Number.isFinite(supplyPerSecond)
      ? supplyPerSecond / TICKS_PER_SECOND
      : Number.MAX_SAFE_INTEGER,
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
