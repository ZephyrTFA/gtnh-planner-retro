// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getShared: vi.fn(),
  importProject: vi.fn(),
  applyView: vi.fn(),
}));

vi.mock("@/lib/hosted-plans/client", () => ({ getSharedHostedPlan: mocks.getShared }));
vi.mock("@/lib/community/client", () => ({ untagCommunityPlan: (plan: unknown) => plan }));
vi.mock("@/lib/plan-view", () => ({ applyPlanView: mocks.applyView }));
vi.mock("@/lib/designs/open-guard", () => ({ isSafeModeAddress: () => false }));
vi.mock("@/store/design-store", () => ({
  useDesignStore: { getState: () => ({ importProjectAsDesign: mocks.importProject }) },
}));

import { isHostedPlanShortId, openHostedPlan, openHostedPlanFromAddress } from "./open-short-link";

const project = {
  schemaVersion: 1,
  id: "plan-1",
  name: "Shared plan",
  recipes: [],
  nodes: [],
  edges: [],
  fuelProfiles: [],
};

beforeEach(() => {
  mocks.getShared.mockReset();
  mocks.importProject.mockReset();
  mocks.applyView.mockReset();
  mocks.getShared.mockResolvedValue({ plan: { shortId: "abcdefghijkl" }, project });
  mocks.importProject.mockResolvedValue(true);
  window.history.replaceState(null, "", "/");
});

describe("hosted short links", () => {
  it("opens the fetched project as a new design", async () => {
    await openHostedPlan("abcdefghijkl");
    expect(mocks.getShared).toHaveBeenCalledWith("abcdefghijkl");
    expect(mocks.importProject).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Shared plan" }),
      "Shared plan",
    );
    expect(mocks.applyView).toHaveBeenCalledTimes(1);
  });

  it("loads the address parameter once and removes it", async () => {
    window.history.replaceState(null, "", "/?plan=abcdefghijkl&lang=zh_cn");
    await openHostedPlanFromAddress();
    expect(mocks.getShared).toHaveBeenCalledWith("abcdefghijkl");
    expect(window.location.search).toBe("?lang=zh_cn");
  });

  it("leaves a community post id for the community arrival loader", async () => {
    const id = "4e472cac-7539-47be-8450-242ad656b9e2";
    window.history.replaceState(null, "", `/?plan=${id}`);
    await openHostedPlanFromAddress();
    expect(mocks.getShared).not.toHaveBeenCalled();
    expect(window.location.search).toBe(`?plan=${id}`);
  });

  it("distinguishes hosted short ids from community UUIDs", () => {
    expect(isHostedPlanShortId("abcdefghijkl")).toBe(true);
    expect(isHostedPlanShortId("4e472cac-7539-47be-8450-242ad656b9e2")).toBe(false);
  });
});
