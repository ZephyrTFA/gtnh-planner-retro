"use client";

import { untagCommunityPlan } from "@/lib/community/client";
import { parseFactoryProjectJson } from "@/lib/import-export";
import { applyPlanView } from "@/lib/plan-view";
import { useDesignStore } from "@/store/design-store";
import { getHostedPlanRevision } from "./client";

/** Open one saved revision as a new design, never over the open plan. */
export async function openHostedPlanRevision(planId: string, revision: number): Promise<boolean> {
  const { project } = await getHostedPlanRevision(planId, revision);
  const parsed = parseFactoryProjectJson(JSON.stringify(untagCommunityPlan(project)));
  if (await useDesignStore.getState().importProjectAsDesign(parsed, parsed.name)) {
    applyPlanView(parsed.view);
    return true;
  }
  return false;
}
