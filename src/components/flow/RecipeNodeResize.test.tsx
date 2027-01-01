// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEmptyProject } from "@/examples";
import { useFactoryStore } from "@/store/factory-store";
import { DEFAULT_WORKSPACE_VIEW, writeWorkspaceView } from "@/lib/workspace-view";
import { DEFAULT_BOARD_VIEW, writeBoardView } from "./board-view";
import { RecipeNode } from "./RecipeNode";

const originalObserver = globalThis.ResizeObserver;
beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  writeWorkspaceView({ ...DEFAULT_WORKSPACE_VIEW });
  writeBoardView({ ...DEFAULT_BOARD_VIEW });
  useFactoryStore.setState({ isReadOnly: false, checklistMode: false });
});
afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalObserver;
  writeWorkspaceView({ ...DEFAULT_WORKSPACE_VIEW });
  writeBoardView({ ...DEFAULT_BOARD_VIEW });
});

describe("resized recipe cards", () => {
  it("gives the painted window the frame's height", () => {
    const recipe = {
      id: "salt",
      name: "Salt",
      machineType: "Electrolyzer",
      minimumTier: "LV",
      durationTicks: 20,
      eut: 16,
      inputs: [{ kind: "item" as const, id: "salt", amount: 1 }],
      outputs: [{ kind: "item" as const, id: "sodium", amount: 1 }],
    };
    const projectNode = {
      id: "n",
      recipeId: recipe.id,
      enabled: true,
      machineCount: 1,
      parallel: 1,
      overclockTier: "LV",
      position: { x: 0, y: 0 },
      size: { width: 300, height: 440 },
    };
    useFactoryStore.getState().setProject({
      ...createEmptyProject(),
      recipes: [recipe],
      nodes: [projectNode],
    });
    const state = useFactoryStore.getState();
    const view = render(
      <ReactFlowProvider>
        <RecipeNode
          {...({ id: projectNode.id } as object as Parameters<typeof RecipeNode>[0])}
          data={{
            projectNode,
            recipe,
            result: state.lastResult.nodes[projectNode.id],
          }}
          selected={false}
        />
      </ReactFlowProvider>,
    );
    const shell = view.container.querySelector<HTMLElement>(".recipe-node-shell");
    const window = view.container.querySelector<HTMLElement>(".recipe-node-window");
    expect(shell?.style.height).toBe("440px");
    expect(window?.style.height).toBe("440px");
  });
});
