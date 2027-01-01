import { parseDatasetManifestJson } from "../import-export";
import type { DatasetManifest, DatasetVersion } from "./types";

export const DEFAULT_DATASET_MANIFEST_URL =
  process.env.NEXT_PUBLIC_GTNH_DATASET_MANIFEST_URL ?? "/datasets/gtnh/datasets.manifest.json";

export async function fetchDatasetManifest(
  manifestUrl = DEFAULT_DATASET_MANIFEST_URL,
): Promise<DatasetManifest> {
  const response = await fetch(withCacheBust(manifestUrl), {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`Could not load dataset manifest (${response.status}).`);
  }

  return parseDatasetManifestJson(await response.text());
}

/**
 * Dataset versions never offered in the picker, even if a manifest still
 * lists them. 2.8.4 is no longer supported; only 2.9 is (plain or with an
 * addon set).
 */
export const HIDDEN_DATASET_VERSION_IDS = new Set(["local-2.8.4"]);

export function listSelectableDatasetVersions(manifest: DatasetManifest): DatasetVersion[] {
  const selectable = manifest.versions.filter(
    (version) => !HIDDEN_DATASET_VERSION_IDS.has(version.id),
  );
  // A manifest holding only hidden versions still needs to offer something.
  return selectable.length > 0 ? selectable : manifest.versions;
}

export function pickDefaultDatasetVersion(manifest: DatasetManifest): DatasetVersion | undefined {
  const selectable = listSelectableDatasetVersions(manifest);
  const preferredId = manifest.latestStableVersion ?? manifest.latestDailyVersion;
  if (preferredId) {
    const preferred = selectable.find((version) => version.id === preferredId);
    if (preferred) {
      return preferred;
    }
  }

  return selectable[0];
}

/**
 * The dataset a plan built on `addonSetId` opens with: the newest version
 * carrying that addon set (the manifest lists newest packs first), or the
 * default version for a plain-pack plan. Undefined when the manifest has no
 * dataset for the set; the plan then stays on what is loaded.
 */
export function datasetVersionForAddonSet(
  manifest: DatasetManifest,
  addonSetId: string | undefined,
): DatasetVersion | undefined {
  if (!addonSetId) {
    const fallback = pickDefaultDatasetVersion(manifest);
    if (!fallback?.addonSet) return fallback;
    return listSelectableDatasetVersions(manifest).find((version) => !version.addonSet) ?? fallback;
  }
  return listSelectableDatasetVersions(manifest).find((version) => version.addonSet?.id === addonSetId);
}

/**
 * A saved plan prefers its exact dataset version. Plans written before that
 * field existed, and plans whose version is no longer offered, use the addon
 * set fallback above.
 */
export function datasetVersionForProject(
  manifest: DatasetManifest,
  datasetVersionId: string | undefined,
  addonSetId: string | undefined,
): DatasetVersion | undefined {
  if (datasetVersionId) {
    const exact = listSelectableDatasetVersions(manifest).find((version) => version.id === datasetVersionId);
    if (exact) return exact;
  }
  return datasetVersionForAddonSet(manifest, addonSetId);
}

/** What the pack picker calls a version: the pack, then its addons. */
export function datasetVersionLabel(version: DatasetVersion): string {
  return version.addonSet ? `${version.gtnhVersion} + ${version.addonSet.label}` : version.gtnhVersion;
}

function withCacheBust(url: string): string {
  const resolvedUrl = new URL(url, window.location.origin);
  resolvedUrl.searchParams.set("t", String(Date.now()));
  return resolvedUrl.toString();
}
