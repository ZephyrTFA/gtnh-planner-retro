# Power generation (src/lib/power)

- Generator cards follow the community "GTNH Power Planner" workbook, decoded in
  `docs/power-planner-math.md`; where the workbook and the Java disagree on flows, the Java
  wins (THTR: TRISO pebbles in, burned pebbles out per 9-hour operation, helium is a kept
  charge; HTGR: fuel, burned fuel and 256 L helium lost per cycle, cycle length from
  onRunningTick's speedups, `htgrOperation` in `sources/reactors.ts`).
- A power card's unlock chip is the tier of the controller's own recipe.
- EU is a wireable resource. The EU-per-unit rate display never splits energy between a
  recipe's outputs (`src/lib/model/rate-unit.ts`).
- A generator-to-machine EU wire is optional. `solver/eu-power.ts` synthesizes an optional EU
  input only for electric recipes; unwired machines keep their ordinary hatch behavior. In Build,
  incoming nameplate EU/s becomes a typed EU/t budget so the existing voltage-tier and amperage
  rules apply. Solve leaves generator counts to the LP. POWER stays out of the material balances.
- EU wires are voltage-checked when created and when saved edges are validated. A generator may
  feed a machine of the same or higher effective voltage; a higher-tier generator cannot feed a
  lower-tier one. Multiblock targets use summed hatch voltage, so multiple lower-tier hatches can
  qualify.
- Coolant cells are ports; the vacuum freezer is a placed machine, not built in.
- "Free" inputs (`FREE_INPUT_ITEM_IDS`) are never consumed or wired.
- Tooltips can lie (the ECE's lubricant line) and the workbook can be wrong (MOX rods);
  the Java wins.
- `boilerFuels`: `euPerItem` is burn ticks, `burnTime` is large-boiler seconds.
- The Railcraft boilers are not in the workbook: they come from Railcraft's own
  `SteamBoiler`/`TileBoiler` (pinned `Railcraft-9.17.36.jar`). The build knob is the tank
  stack's size, which drives fuel, water, steam and warm-up together; low pressure runs
  500 C on a16-tick cycle, high pressure1000 C on8. The pack's `railcraft.cfg` ships
  `fuelPerSteamMultiplier` at1.0, not the code default of8.0. Liquid fuels are only what
  the pack registers with `FuelManager` (Railcraft, GT++, EnderIO); lava is not one.
- On load, `resynthesizePowerRecipes` must run before `dropCrossFormConnections`, or power
  cards lose their fuel wires. A cloned power card remints its owned recipe.
- The closed-plan rule waives unwired power outputs, or old generators load dead.
- The Java to check against is GT5U tag `5.09.54.20`, not the newer local clone. Table
  fixes where it beats the workbook go in the extractor's "Java corrections" section;
  never hand-edit `power-planner-data.json`. Regenerate from
  `~/Downloads/Copy of GTNH Power Planner 2.9.xlsx` (the copy whose EOH sheet is "13. EOH").
- New flow names resolve through `tools/power-resource-map.mjs` (`AUX_NAMES`); an
  unresolved name shows as a stat, not a port.
- Retiring a select option key needs `legacyKeys`: shipped plans store the old key.
- The `water` group is water generation, not power: the GT steam Water Pump, Railcraft's
  Water Tank, the EnderIO Reservoir and Automagy's Thirsty Tank (`sources/water.ts`). None
  has a recipe map, so none is in the dataset; each is a source here instead. Humidity is
  the biome's `rainingStrength`, a dial the player sets, and every rate is float32 math.
  The EnderIO build in this pack reads neither rain nor biome: its rate is flat.
- Exam: `power.test.ts`, `rotor-data.test.ts` and each `sources/*.test.ts` (Java values).
  `sources/railcraft-boilers.test.ts` pins the six patterns, the cycle math and the warm-up;
  `sources/water.test.ts` pins the four generators' truncation, floors and weather factors.
