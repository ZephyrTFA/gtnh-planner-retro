// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRevision: vi.fn(),
  importProject: vi.fn(),
  applyView: vi.fn(),
}));

vi.mock("@/lib/hosted-plans/client", () => ({ getHostedPlanRevision: mocks.getRevision }));
vi.mock("@/lib/community/client", () => ({ untagCommunityPlan: (plan: unknown) => plan }));
vi.mock("@/lib/plan-view", () => ({ applyPlanView: mocks.applyView }));
vi.mock("@/store/design-store", () => ({
  useDesignStore: { getState: () => ({ importProjectAsDesign: mocks.importProject }) },
}));

import { openHostedPlanRevision } from "./open-revision";

const project = {
  schemaVersion: 1,
  id: "plan-1",
  name: "Revision plan",
  recipes: [],
  nodes: [],
  edges: [],
  fuelProfiles: [],
};

beforeEach(() => {
  mocks.getRevision.mockReset();
  mocks.importProject.mockReset();
  mocks.applyView.mockReset();
  mocks.getRevision.mockResolvedValue({
    revision: { revision: 2, createdAt: "2027-01-01T00:00:00.000Z" },
    project,
  });
  mocks.importProject.mockResolvedValue(true);
});

describe("hosted revision opening", () => {
  it("opens the fetched revision as a new design", async () => {
    await expect(openHostedPlanRevision("plan-id", 2)).resolves.toBe(true);
    expect(mocks.getRevision).toHaveBeenCalledWith("plan-id", 2);
    expect(mocks.importProject).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Revision plan" }),
      "Revision plan",
    );
    expect(mocks.applyView).toHaveBeenCalledTimes(1);
  });

  it("leaves the open design alone when the arrival guard refuses it", async () => {
    mocks.importProject.mockResolvedValue(false);
    await expect(openHostedPlanRevision("plan-id", 2)).resolves.toBe(false);
    expect(mocks.applyView).not.toHaveBeenCalled();
  });
});
