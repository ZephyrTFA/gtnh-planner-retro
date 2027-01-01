"use client";

import { untagCommunityPlan } from "@/lib/community/client";
import { parseFactoryProjectJson } from "@/lib/import-export";
import { applyPlanView } from "@/lib/plan-view";
import { isSafeModeAddress } from "@/lib/designs/open-guard";
import { useDesignStore } from "@/store/design-store";
import { getSharedHostedPlan } from "./client";

const SHORT_ID = /^[A-Za-z0-9]{12}$/;

export function isHostedPlanShortId(value: string): boolean {
  return SHORT_ID.test(value);
}

let arrivalHostedPlanId: string | undefined = (() => {
  try {
    return new URLSearchParams(window.location.search).get("plan") || undefined;
  } catch {
    return undefined;
  }
})();

/** Open a hosted short link as a new design, never over the open plan. */
export async function openHostedPlan(shortId: string): Promise<void> {
  const { project } = await getSharedHostedPlan(shortId);
  const parsed = parseFactoryProjectJson(JSON.stringify(untagCommunityPlan(project)));
  if (await useDesignStore.getState().importProjectAsDesign(parsed, parsed.name)) {
    applyPlanView(parsed.view);
  }
}

/** Open the short id captured at load, then remove it from the address. */
export async function openHostedPlanFromAddress(): Promise<void> {
  const shortId = arrivalHostedPlanId ?? currentHostedPlanId();
  arrivalHostedPlanId = undefined;
  if (!shortId || !isHostedPlanShortId(shortId)) {
    return;
  }
  clearHostedPlanAddress();
  if (isSafeModeAddress()) {
    return;
  }
  try {
    await openHostedPlan(shortId);
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "That plan link could not be opened.");
  }
}

function currentHostedPlanId(): string | undefined {
  try {
    return new URLSearchParams(window.location.search).get("plan") || undefined;
  } catch {
    return undefined;
  }
}

function clearHostedPlanAddress(): void {
  try {
    const params = new URLSearchParams(window.location.search);
    params.delete("plan");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
  } catch {
    // A tidy address bar is never worth breaking the plan load.
  }
}
