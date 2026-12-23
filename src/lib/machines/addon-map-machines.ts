/**
 * Addon maps from older exports without handlers (one machine runs each), keyed
 * by the recipe map id: the machine that really runs them. New exports keep the
 * multiblock handler; this fallback also covers maps with no catalyst data.
 * Two GTNL maps share a display name with another map ("Rock Breaker" with GT's,
 * "Hydraulic Manufacturing" between the Steam Manufacturer and the Perfect
 * Steam Progenitor), so the id decides.
 */
export const ADDON_MAP_MACHINES: Record<string, string> = {
  "gtnl.recipe.steam_carpenter": "Steam Carpenter",
  "gtnl.recipe.steam_cracker": "Steam Cracker",
  "gtnl.recipe.lava_maker": "Steam Stone Superheater",
  "gtnl.recipe.steam_extractinator": "Steam Extractinator",
  "gtnl.recipe.rock_breaker": "Steam Rock Breaker",
  "gtnl.recipe.steam_manufacturer": "Steam Manufacturer",
  "gtnl.recipe.steam_gate_assembler": "Perfect Steam Progenitor",
  "gtnl.recipe.primitive_brick_kiln": "Updraft Kiln",
  "gtnl.recipe.infernal_coke_oven": "Infernal Coke Oven",
  // TST's debug recipe pool has no catalyst in the oracle export.
  "tst.common.recipe.AdvCircuitAssemblyLineRecipeMap.name": "Advanced Circuit Assembly Line",
};
