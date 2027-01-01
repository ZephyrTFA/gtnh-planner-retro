import { beforeEach, describe, expect, it } from "vitest";
import { createEmptyProject } from "@/examples";
import { useFactoryStore, withCurrentDatasetVersion } from "./factory-store";

describe("plan dataset version", () => {
  beforeEach(() => {
    useFactoryStore.setState({ isReadOnly: false, undoHistory: [], redoHistory: [] });
    useFactoryStore.getState().setProject(createEmptyProject());
  });

  it("records the exact version when a dataset loads", () => {
    useFactoryStore.getState().setDataset({
      schemaVersion: 1,
      recipes: [],
      resources: [],
      datasetVersionId: "stable-2.9.0-tst",
      gtnhVersion: "2.9.0",
      sourceInfo: { sourceId: "unknown", generatedAt: "2027-01-01" },
      oreDictionary: {},
      recipeMaps: [],
      generatedAt: "2027-01-01",
    } as never);

    expect(useFactoryStore.getState().project.datasetVersionId).toBe("stable-2.9.0-tst");
  });

  it("stamps a matching loaded dataset during hydration", () => {
    const project = { ...createEmptyProject(), addonSetId: "tst" };
    const dataset = { datasetVersionId: "stable-2.9.3-tst" } as never;
    const manifest = {
      versions: [{ id: "stable-2.9.3-tst", addonSet: { id: "tst" } }],
    } as never;

    expect(withCurrentDatasetVersion(project, dataset, manifest).datasetVersionId).toBe(
      "stable-2.9.3-tst",
    );
  });

  it("updates the addon set and exact version together", () => {
    useFactoryStore.getState().setProjectAddonSet("tst", "stable-2.9.0-tst");

    expect(useFactoryStore.getState().project).toMatchObject({
      addonSetId: "tst",
      datasetVersionId: "stable-2.9.0-tst",
    });
  });
});
