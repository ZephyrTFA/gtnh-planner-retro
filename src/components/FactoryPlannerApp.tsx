"use client";

import "@/lib/zod-config";

import {
  noteRecipesRefreshed,
  noteRecipesRequested,
  recipesToRefresh,
  resolveProjectRecipes,
} from "@/lib/datasets/refresh-project-recipes";
import type { Recipe } from "@/lib/model/types";
import { useCallback, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import {
  DEFAULT_DATASET_MANIFEST_URL,
  datasetVersionForProject,
  fetchDatasetManifest,
  pickDefaultDatasetVersion,
} from "@/lib/datasets";
import {
  initRecipeDatasetVersion,
} from "@/lib/datasets/browser-loader";
import { loadResourceHistory, useFactoryStore } from "@/store/factory-store";
import { loadItemNames } from "@/lib/item-names";
import { getActiveLanguage, t, useLanguage, useT } from "@/lib/i18n";
import { applyLanguage } from "@/lib/i18n/apply";
import { useCommunityAuthStore } from "@/store/community-auth-store";
import { useDesignStore } from "@/store/design-store";
import { recordResourceTrend, resetResourceTrends } from "@/lib/resource-trends";
import { RIGHT_PANEL_MIN_WIDTH, useWorkspaceView, writeWorkspaceView } from "@/lib/workspace-view";
import { openCommunityPost } from "@/lib/community/open-post";
import { openPlanCodeFromAddress } from "@/lib/open-plan-code";
import { isHostedPlanShortId, openHostedPlanFromAddress } from "@/lib/hosted-plans/open-short-link";
import { retryPendingPostFollows } from "@/lib/community/post-follow";
import { forgetSharedPlanId, readSharedPlanId, syncSharedPlanAddress } from "@/lib/community/shared-link";
import { useIsCompactViewport } from "@/lib/compact-view";
import { startLibrarySync } from "@/lib/library/library-sync";
import { startDesignTabSync } from "@/store/design-store";
import { openLibrary, useLibraryTab } from "@/lib/library/library-tab";
import { BoardErrorBoundary } from "./BoardErrorBoundary";
import { useWelcomeTab } from "@/lib/welcome/welcome-tab";
import { AppHeader } from "./AppHeader";
import { LibraryPage } from "./library/LibraryPage";
import { WelcomePage } from "./welcome/WelcomePage";
import { PlanIdentityDrawer } from "./PlanIdentityDrawer";
import { SharedAddressSync } from "./SharedAddressSync";
import { PublicViewBar } from "./community/PublicViewBar";
import { ViewOnlyNotice } from "./community/ViewOnlyNotice";
import { TabConflictNotice } from "./TabConflictNotice";
import { BlueprintSaveDialog } from "./BlueprintSaveDialog";
import { RecoveryNotice } from "./RecoveryNotice";
import { PowerSourceOverlay } from "./PowerSourceOverlay";
import { FactoryFlow } from "./flow/FactoryFlow";
import { useBoardSoundEffects } from "./flow/use-board-sound-effects";
import { InspectorPanel } from "./InspectorPanel";
import { PanelResizeHandle } from "./PanelResizeHandle";
import { PanelDrawer } from "./PanelDrawer";
import { RecipeBrowser } from "./RecipeBrowser";
import { HOSTED_PLANS_ENABLED, ONLINE_FEATURES } from "@/lib/site";
import { useProjectResourceArt } from "@/lib/datasets/use-resource-art";

export function FactoryPlannerApp() {
  const project = useFactoryStore((state) => state.project);
  const lastResult = useFactoryStore((state) => state.lastResult);
  const workspace = useWorkspaceView();
  const isCompact = useIsCompactViewport();
  const hydrateResourceHistory = useFactoryStore((state) => state.hydrateResourceHistory);
  const hydrateDesigns = useDesignStore((state) => state.hydrate);
  const saveActiveProject = useDesignStore((state) => state.saveActiveProject);
  const activeDesignId = useDesignStore((state) => state.activeDesignId);
  const setDatasetManifest = useFactoryStore((state) => state.setDatasetManifest);
  const setDataset = useFactoryStore((state) => state.setDataset);
  const refreshProjectRecipes = useFactoryStore((state) => state.refreshProjectRecipes);
  const setDatasetLoading = useFactoryStore((state) => state.setDatasetLoading);
  const setDatasetError = useFactoryStore((state) => state.setDatasetError);
  const hydratedRef = useRef(false);
  // Which stored recipes have been checked against which dataset version, so
  // a design opened after the dataset landed (tab switch, hydrated plan) gets
  // the boot load's refresh once, and again when a synced or copied plan
  // brings a recipe back without its runtime table (recipesToRefresh).
  const checkedRecipesRef = useRef<Map<string, boolean>>(new Map());
  const requestedRecipesRef = useRef<WeakSet<Recipe>>(new WeakSet());
  const datasetVersionId = useFactoryStore((state) => state.dataset?.datasetVersionId);
  const datasetManifest = useFactoryStore((state) => state.datasetManifest);
  const datasetManifestUrl = useFactoryStore((state) => state.datasetManifestUrl);
  const projectAddonSetId = useFactoryStore((state) => state.project.addonSetId);
  const projectDatasetVersionId = useFactoryStore((state) => state.project.datasetVersionId);
  const itemLanguage = useLanguage((state) => state.language);
  // The page is prerendered in English, so hydration renders English; the
  // address's `?lang=` or the saved language takes over here, before the first
  // paint (src/lib/i18n).
  useLayoutEffect(() => {
    const language = getActiveLanguage();
    if (language !== "en_US") void applyLanguage(language);
  }, []);
  // The dataset version last asked for. A load that finishes after a newer one
  // was asked for (boot loads the plain pack, then the hydrated plan wants its
  // addon set) must not land over it.
  const requestedDatasetVersionRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!datasetVersionId) {
      return;
    }
    const version = datasetManifest?.versions.find((entry) => entry.id === datasetVersionId);
    if (!version) {
      return;
    }
    const pending = recipesToRefresh(
      project.recipes,
      version.id,
      checkedRecipesRef.current,
      requestedRecipesRef.current,
    );
    if (pending.length === 0) {
      return;
    }
    noteRecipesRequested(pending, version.id, checkedRecipesRef.current, requestedRecipesRef.current);
    let cancelled = false;
    void resolveProjectRecipes(
      datasetManifestUrl ?? DEFAULT_DATASET_MANIFEST_URL,
      version,
      pending,
    ).then(({ refreshed, migration }) => {
      noteRecipesRefreshed(refreshed, version.id, checkedRecipesRef.current);
      if (!cancelled && refreshed.length > 0) {
        refreshProjectRecipes(refreshed, migration);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [datasetManifest, datasetManifestUrl, datasetVersionId, project.recipes, refreshProjectRecipes]);
  useBoardSoundEffects();
  const skipInitialSaveRef = useRef(true);
  const saveTimeoutRef = useRef<number | undefined>(undefined);

  const loadDatasetVersion = useCallback(
    async (versionId: string) => {
      const state = useFactoryStore.getState();
      const manifest = state.datasetManifest;
      const manifestUrl = state.datasetManifestUrl ?? DEFAULT_DATASET_MANIFEST_URL;
      const version = manifest?.versions.find((entry) => entry.id === versionId);

      if (!manifest || !version) {
        setDatasetError(t("Dataset version \"{version}\" is not available in the manifest.", { version: versionId }));
        return;
      }

      requestedDatasetVersionRef.current = versionId;
      const superseded = () => requestedDatasetVersionRef.current !== versionId;
      try {
        setDatasetLoading(true);
        const dataset = await initRecipeDatasetVersion(manifestUrl, version);
        if (superseded()) return;
        setDataset(dataset);
        if (hydratedRef.current) {
          const design = useDesignStore.getState();
          if (design.activeDesignId && !useFactoryStore.getState().isReadOnly) {
            void design.saveActiveProject(design.activeDesignId, useFactoryStore.getState().project);
          }
        }
        const projectRecipes = useFactoryStore.getState().project.recipes;
        if (projectRecipes.length > 0) {
          const { refreshed, migration } = await resolveProjectRecipes(manifestUrl, version, projectRecipes);
          if (superseded()) return;
          const checked = new Map<string, boolean>();
          noteRecipesRequested(projectRecipes, version.id, checked, requestedRecipesRef.current);
          noteRecipesRefreshed(refreshed, version.id, checked);
          checkedRecipesRef.current = checked;
          refreshProjectRecipes(refreshed, migration);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : t("Dataset load failed.");
        setDatasetError(message);
      }
    },
    [refreshProjectRecipes, setDataset, setDatasetError, setDatasetLoading],
  );

  useEffect(() => {
    const cancelHydration = scheduleIdleWork(() => {
      hydrateResourceHistory(loadResourceHistory());

      void hydrateDesigns()
        .then(async () => {
          try {
            // Hosted short ids and community post ids share the `plan` parameter.
            // Dispatch by the id shape so enabling both APIs does not make either
            // loader consume the other's link.
            const sharedPlanId = readSharedPlanId();
            if (sharedPlanId && (ONLINE_FEATURES || (HOSTED_PLANS_ENABLED && isHostedPlanShortId(sharedPlanId)))) {
              try {
                if (HOSTED_PLANS_ENABLED && isHostedPlanShortId(sharedPlanId)) {
                  await openHostedPlanFromAddress();
                } else if (ONLINE_FEATURES) {
                  // Own posts open for editing; everyone else's opens for viewing.
                  await openCommunityPost({ id: sharedPlanId });
                }
              } finally {
                // Release the arrival guard, then set the address explicitly:
                // React may already have run the viewer's address effect.
                forgetSharedPlanId();
                syncSharedPlanAddress(useDesignStore.getState().publicView?.id
                  ?? useFactoryStore.getState().project.metadata?.communityPlanId);
              }
            }
          } catch (error) {
            console.error(
              error instanceof Error ? error.message : "Importing the shared setup failed.",
            );
          }
          // A copied plan's link (#p=...) opens as a new tab of its own.
          await openPlanCodeFromAddress();
        })
        .finally(() => {
          // Autosave stays parked until the stored design is on the canvas.
          // Releasing it earlier would let the empty starting plan be written
          // over the design that is still loading.
          hydratedRef.current = true;
        });
    }, 800);

    return cancelHydration;
  }, [hydrateDesigns, hydrateResourceHistory]);

  // A copied plan's link pasted into the address bar of an open tab fires
  // no load, only a hash change.
  useEffect(() => {
    const onHashChange = () => {
      if (hydratedRef.current) {
        void openPlanCodeFromAddress();
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // The library follows the account: sign-in starts the sync, sign-out stops
  // it, and every change here reaches the other devices a few seconds later.
  useEffect(() => startLibrarySync(), []);

  // Other browser tabs of the planner share this library: keep the open
  // design current with their saves (design-store.ts, canvasBase).
  useEffect(() => startDesignTabSync(), []);

  // A plan saved with another dataset's art (another site, an older build) is
  // drawn with this dataset's, looked up by each resource's kind and id.
  useProjectResourceArt();

  // Recorded here rather than in the resource panel: the charts must not lose
  // their history because the right column happened to be closed, and every
  // path that re-solves lands in `lastResult` whether it came from the board,
  // an undo, or a dataset reload.
  useEffect(() => {
    recordResourceTrend(lastResult);
  }, [lastResult]);

  // A different design is a different story, so the chart starts over.
  useEffect(() => {
    resetResourceTrends();
  }, [activeDesignId]);

  useEffect(() => {
    let cancelled = false;

    async function loadManifest() {
      try {
        setDatasetLoading(true);
        const manifest = await fetchDatasetManifest(DEFAULT_DATASET_MANIFEST_URL);
        if (cancelled) {
          return;
        }

        setDatasetManifest(manifest, DEFAULT_DATASET_MANIFEST_URL);
        // The open plan's pack decides which version loads (the effect below).
        if (!pickDefaultDatasetVersion(manifest)) {
          setDatasetLoading(false);
        }
      } catch (error) {
        if (cancelled) {
          return;
        }

        const message = error instanceof Error ? error.message : t("Dataset manifest load failed.");
        setDatasetError(message);
      }
    }

    void loadManifest();

    return () => {
      cancelled = true;
    };
  }, [loadDatasetVersion, setDatasetError, setDatasetLoading, setDatasetManifest]);

  // A plan remembers its exact dataset version. Older plans fall back to their
  // addon set, or the plain pack when they have neither field.
  useEffect(() => {
    if (!datasetManifest) return;
    const wanted = datasetVersionForProject(datasetManifest, projectDatasetVersionId, projectAddonSetId);
    if (!wanted) return;
    if (wanted.id === requestedDatasetVersionRef.current && wanted.id === datasetVersionId) {
      // The plan arrived after its dataset. Record the version without downloading it again.
      if (!projectDatasetVersionId) {
        useFactoryStore.getState().setProjectAddonSet(projectAddonSetId, wanted.id);
      }
      return;
    }
    void loadDatasetVersion(wanted.id);
  }, [datasetManifest, datasetVersionId, loadDatasetVersion, projectAddonSetId, projectDatasetVersionId]);

  // Item names in the chosen language follow the loaded dataset.
  useEffect(() => {
    void loadItemNames(datasetManifest?.versions.find((entry) => entry.id === datasetVersionId), itemLanguage);
  }, [datasetManifest, datasetVersionId, itemLanguage]);

  // The pack picker sets the open plan's pack; the effect above loads it. A
  // read-only plan refuses the edit and keeps its own pack.
  const choosePack = useCallback((versionId: string) => {
    const state = useFactoryStore.getState();
    const version = state.datasetManifest?.versions.find((entry) => entry.id === versionId);
    if (version) state.setProjectAddonSet(version.addonSet?.id, version.id);
  }, []);

  useEffect(() => {
    if (!hydratedRef.current) {
      return;
    }

    if (skipInitialSaveRef.current) {
      skipInitialSaveRef.current = false;
      return;
    }

    if (saveTimeoutRef.current !== undefined) {
      window.clearTimeout(saveTimeoutRef.current);
    }

    // The design id is captured here, alongside the plan it belongs to. The
    // save can land up to ~1.5s later, by which point the active design may
    // have changed; the store drops the write rather than misfiling it.
    const savingDesignId = activeDesignId;
    saveTimeoutRef.current = window.setTimeout(() => {
      scheduleIdleWork(() => {
        void saveActiveProject(savingDesignId, project);
      }, 1200);
    }, 350);

    return () => {
      if (saveTimeoutRef.current !== undefined) {
        window.clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [activeDesignId, project, saveActiveProject]);

  // Posts edited while signed out catch up the moment an account is back.
  const communityUser = useCommunityAuthStore((state) => state.user);
  useEffect(() => {
    if (communityUser) {
      retryPendingPostFollows();
    }
  }, [communityUser]);

  return (
    // Height in --ui-dvh (see ui-scale.ts: the shell is CSS-zoomed and viewport
    // units are not divided by zoom). dvh, not vh, so a phone's collapsing
    // address bar never hides the board's bottom row.
    //
    // No minimum height: a shell taller than the window scrolls the page and
    // adds a scrollbar that skews `window.innerWidth` measurements. The board
    // and panels carry their own floors.
    <div className="ui-scale-shell flex h-[calc(100*var(--ui-dvh))] flex-col bg-canvas text-fg">
      <RecipeBookOpener />
      <PlacementRevealer />
      <SharedAddressSync />
      <AppHeader onLoadDatasetVersion={choosePack} />
      {isCompact ? (
        <CompactWorkspace workspace={workspace} onLoadDatasetVersion={choosePack} />
      ) : (
        <ColumnWorkspace workspace={workspace} onLoadDatasetVersion={choosePack} />
      )}
      {/* The power source picker portals to the body, so it works from either
          layout and outranks the drawers on compact. */}
      <PowerSourceOverlay />
      {/* Every pocket-to-shelf path (card save, share-a-pocket,
          overwrite) confirms through this one dialog. */}
      <BlueprintSaveDialog />
      <RecoveryNotice />
    </div>
  );
}

interface WorkspaceProps {
  workspace: ReturnType<typeof useWorkspaceView>;
  onLoadDatasetVersion: (versionId: string) => void;
}

/**
 * Opens the left column whenever a resource is browsed: the recipe book
 * renders there, so with the column folded (a desktop rail or a closed phone
 * drawer) the answer would render into nothing. The resource is a fresh
 * object on every ask, so asking the same one twice opens the column twice.
 */
function RecipeBookOpener() {
  const browsedResource = useFactoryStore((state) => state.recipeBrowserResource);
  const isCompact = useIsCompactViewport();

  useEffect(() => {
    if (!browsedResource) {
      return;
    }
    // On a phone the two columns are drawers over the board, one at a time.
    writeWorkspaceView(
      isCompact ? { leftPanelOpen: true, rightPanelOpen: false } : { leftPanelOpen: true },
    );
  }, [browsedResource, isCompact]);

  return null;
}

/**
 * On a phone, closes the drawer once something has been placed, since the
 * drawer covers the board the card landed on. The board flashes the new card
 * at the same moment (see FactoryFlow).
 */
function PlacementRevealer() {
  const placedBoardToken = useFactoryStore((state) => state.placedBoardToken);
  const isCompact = useIsCompactViewport();

  useEffect(() => {
    if (placedBoardToken === 0 || !isCompact) {
      return;
    }
    writeWorkspaceView({ leftPanelOpen: false, rightPanelOpen: false });
  }, [placedBoardToken, isCompact]);

  return null;
}

/** The board and its plan details, below the shared application bar. */
function BoardColumn() {
  const covering = useCoveringPage();
  const publicView = useDesignStore((state) => state.publicView);
  const boardDesignKey = useDesignStore((state) => state.activeDesignId ?? state.publicView?.id);

  return (
    <div className="grid h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]">
      <div className="min-w-0">
        {covering ? null : publicView ? <PublicViewBar key={publicView.id} /> : <PlanIdentityDrawer />}
        {covering ? null : <TabConflictNotice />}
      </div>
      {/*
        Welcome COVERS the board rather than replacing it: unmounting the board
        would throw away the camera, routed wires and solve.
      */}
      <div className="relative min-h-0">
        <BoardErrorBoundary
          resetKey={boardDesignKey}
          onOpenLibrary={() => {
            const { activeDesignId, closeDesign } = useDesignStore.getState();
            if (activeDesignId) void closeDesign(activeDesignId);
            openLibrary();
          }}
        >
          <FactoryFlow />
        </BoardErrorBoundary>
        {covering === "welcome" ? (
          <div className="absolute inset-0 z-40">
            <WelcomePage />
          </div>
        ) : covering === "shelf" ? (
          <div className="absolute inset-0 z-40">
            <LibraryPage />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Which page, if any, is covering the board. Welcome and the shelf never show
 * together. With NO design open the shelf is shown regardless of its flag,
 * because a board with no design behind it could not save an edit.
 */
function useCoveringPage(): "welcome" | "shelf" | undefined {
  const welcome = useWelcomeTab();
  const shelf = useLibraryTab();
  const isHydrated = useDesignStore((state) => state.isHydrated);
  const hasActiveDesign = useDesignStore((state) => state.activeDesignId !== undefined || state.publicView !== undefined);
  if (welcome.active) {
    return "welcome";
  }
  if (shelf.active || (isHydrated && !hasActiveDesign)) {
    return "shelf";
  }
  return undefined;
}

function ColumnWorkspace({ workspace, onLoadDatasetVersion }: WorkspaceProps) {
  const t = useT();
  // While Welcome covers the board, the resource column (which reads the
  // hidden board's solve) folds to a blank strip WITHOUT writing the workspace
  // view, so it returns as it was.
  const covering = useCoveringPage();
  const poolMode = useFactoryStore((state) => state.project.poolMode === true);
  const worksheet = poolMode;
  const rightPanelShown = workspace.rightPanelOpen && !covering && !worksheet;
  const leftWidth = workspace.leftPanelOpen ? 256 : RAIL_WIDTH;
  const mainRef = useRef<HTMLElement>(null);
  // A drag paints straight onto the grid: one style write per move, no
  // workspace write and no render until the handle is let go.
  const previewRightPanelWidth = useCallback((width: number) => {
    mainRef.current?.style.setProperty("--right-panel-width", `${width}px`);
  }, []);

  return (
    <>
      {/* The four-column item browser is 256px wide; the resource column
          starts at 234px for names, rates and controls and drags wider from
          its left edge. A closed column drops to a rail wide enough for one
          button, so the way back is always on screen and the board never has
          to give the width back to a hover target. */}
      <main
        ref={mainRef}
        className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden"
        style={{
          "--right-panel-width": `${workspace.rightPanelWidth}px`,
          // Keep the toolbar's fit budget stable when Pool hides this column.
          "--toolbar-hidden-panel-width": worksheet && !covering
            ? `${workspace.rightPanelOpen ? workspace.rightPanelWidth : RAIL_WIDTH}px`
            : "0px",
          gridTemplateColumns: [
            `${leftWidth}px`,
            "minmax(0,1fr)",
            // With a page over the board the resource column is not folded, it is
            // GONE: nothing to open, no rail to hint that there is.
            // A wide column gives way on a narrow window, down to its own
            // minimum, so the board always keeps BOARD_MIN_WIDTH.
            rightPanelShown
              ? `max(${RIGHT_PANEL_MIN_WIDTH}px, min(var(--right-panel-width), calc(100% - ${leftWidth + BOARD_MIN_WIDTH}px)))`
              : covering || worksheet ? "0px" : `${RAIL_WIDTH}px`,
          ].join(" "),
        } as CSSProperties}
      >
        {/* Each column carries its own same-height header row. The browser
            owns its header, so it stays a direct grid item with no wrapper. */}
        {workspace.leftPanelOpen ? (
          <ViewerAwareBrowser onLoadDatasetVersion={onLoadDatasetVersion} />
        ) : (
          <PanelRail side="left" label={t("Items")} />
        )}
        <BoardColumn />
        {rightPanelShown ? (
          <div className="relative h-full min-h-0 min-w-0">
            <PanelResizeHandle
              width={workspace.rightPanelWidth}
              onPreview={previewRightPanelWidth}
            />
            <InspectorPanel />
          </div>
        ) : covering || worksheet ? null : (
          <PanelRail side="right" label={t("Resources")} />
        )}
      </main>
    </>
  );
}

/**
 * One column: the board, with the other two as drawers over it. Only one
 * drawer at a time, so opening either closes the other.
 */
function CompactWorkspace({ workspace, onLoadDatasetVersion }: WorkspaceProps) {
  const t = useT();
  // The resource drawer reads the board's books; under a covering page it
  // is not there at all, handle included.
  const covering = useCoveringPage();
  const poolMode = useFactoryStore((state) => state.project.poolMode === true);
  const worksheet = poolMode;
  const openLeft = () => writeWorkspaceView({ leftPanelOpen: true, rightPanelOpen: false });
  const openRight = () => writeWorkspaceView({ leftPanelOpen: false, rightPanelOpen: true });

  return (
    <main className="relative min-h-0 flex-1 overflow-hidden">
      <BoardColumn />
      <PanelDrawer
        side="left"
        label={t("items")}
        open={workspace.leftPanelOpen}
        onOpen={openLeft}
        onClose={() => writeWorkspaceView({ leftPanelOpen: false })}
      >
        <ViewerAwareBrowser onLoadDatasetVersion={onLoadDatasetVersion} />
      </PanelDrawer>
      {covering || worksheet ? null : (
        <PanelDrawer
          side="right"
          label={t("resources")}
          open={workspace.rightPanelOpen}
          onOpen={openRight}
          onClose={() => writeWorkspaceView({ rightPanelOpen: false })}
        >
          <InspectorPanel />
        </PanelDrawer>
      )}
    </main>
  );
}

/** Wide enough for one 24px button plus its border. */
const RAIL_WIDTH = 26;

/** What the board keeps however wide the right column was dragged (shell px). */
const BOARD_MIN_WIDTH = 320;

/**
 * What a closed side column leaves behind: a 26px rail with the button that
 * reopens it and the column's name set sideways. A rail, not a hover-to-peek
 * edge, which fires by accident whenever the mouse crosses it.
 */
function PanelRail({ side, label }: { side: "left" | "right"; label: string }) {
  const t = useT();
  const open = () =>
    writeWorkspaceView(side === "left" ? { leftPanelOpen: true } : { rightPanelOpen: true });

  // One button, the whole rail: a bare chevron at the top and the name
  // running down it. No box, no tooltip; the rail is the thing you click.
  return (
    <button
      type="button"
      onClick={open}
      aria-label={t("Show {label}", { label })}
      className={[
        "flex h-full w-full flex-col items-center gap-2 bg-surface pt-1.5 text-fg-muted transition-colors hover:bg-[#2a2d33]",
        side === "left" ? "border-r border-line" : "border-l border-line",
      ].join(" ")}
    >
      {/* One drawing for both sides, mirrored, so they cannot differ. */}
      <span className="flex h-6 w-6 shrink-0 items-center justify-center">
        <svg
          viewBox="0 0 16 16"
          className={["h-4 w-4", side === "left" ? "" : "rotate-180"].join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M6 3l5 5-5 5" />
        </svg>
      </span>
      <span
        aria-hidden
        className="min-h-0 flex-1 text-[12px] font-semibold uppercase tracking-widest"
        style={{ writingMode: "vertical-rl", textOrientation: "mixed" }}
      >
        <span className={side === "right" ? "rotate-180" : undefined}>{label}</span>
      </span>
    </button>
  );
}

function scheduleIdleWork(callback: () => void, timeout: number) {
  const browserWindow = window as Window &
    typeof globalThis & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

  if (browserWindow.requestIdleCallback && browserWindow.cancelIdleCallback) {
    const idleId = browserWindow.requestIdleCallback(callback, { timeout });
    return () => browserWindow.cancelIdleCallback?.(idleId);
  }

  const timeoutId = globalThis.setTimeout(callback, 0);
  return () => globalThis.clearTimeout(timeoutId);
}

function ViewerAwareBrowser({ onLoadDatasetVersion }: Pick<WorkspaceProps, "onLoadDatasetVersion">) {
  const readOnly = useFactoryStore(state => state.isReadOnly);
  if (!readOnly) return <RecipeBrowser onLoadDatasetVersion={onLoadDatasetVersion} />;
  return <div className="relative h-full min-h-0 overflow-hidden">
    <div inert className="h-full opacity-30 grayscale"><RecipeBrowser onLoadDatasetVersion={onLoadDatasetVersion} /></div>
    <ViewOnlyNotice />
  </div>;
}
