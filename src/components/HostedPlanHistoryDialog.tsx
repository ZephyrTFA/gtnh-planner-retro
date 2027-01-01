"use client";

import { History, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { HostedPlanRequestError, listHostedPlanRevisions } from "@/lib/hosted-plans/client";
import { openHostedPlanRevision } from "@/lib/hosted-plans/open-revision";
import type { HostedPlanRevisionMeta } from "@/lib/requests/plan-schema";

/** The owner's saved revisions. Opening one uses the normal new-design import path. */
export function HostedPlanHistoryDialog({
  planId,
  onClose,
}: {
  planId: string;
  onClose: () => void;
}) {
  const t = useT();
  const [revisions, setRevisions] = useState<HostedPlanRevisionMeta[]>();
  const [error, setError] = useState<string>();
  const [opening, setOpening] = useState<number>();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    void listHostedPlanRevisions(planId).then(
      (rows) => {
        if (!cancelled) setRevisions(rows);
      },
      (reason: unknown) => {
        if (cancelled) return;
        if (reason instanceof HostedPlanRequestError && reason.status === 404) {
          setRevisions([]);
        } else {
          setError(t("Could not load history."));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [planId, t]);

  const open = async (revision: number) => {
    setOpening(revision);
    setError(undefined);
    try {
      if (await openHostedPlanRevision(planId, revision)) {
        onClose();
      } else {
        setError(t("Could not open revision."));
      }
    } catch {
      setError(t("Could not open revision."));
    } finally {
      setOpening(undefined);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-neutral-950/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="hosted-history-title"
        className="flex max-h-[calc(90*var(--ui-vh))] w-full max-w-lg flex-col gap-3 overflow-y-auto rounded border border-line-strong bg-surface p-4 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 id="hosted-history-title" className="flex items-center gap-2 text-base font-semibold">
            <History aria-hidden className="h-4 w-4" />
            {t("History")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="rounded p-1 text-fg-subtle hover:bg-surface-raised"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        ) : null}
        {!revisions && !error ? (
          <div className="grid place-items-center py-8 text-fg-muted" aria-label={t("Loading")}>
            <LoaderCircle className="h-5 w-5 animate-spin" />
          </div>
        ) : null}
        {revisions?.length === 0 ? (
          <p className="py-4 text-sm text-fg-muted">{t("No hosted history.")}</p>
        ) : null}
        {revisions && revisions.length > 0 ? (
          <ul className="grid gap-2">
            {revisions.map((row) => (
              <li
                key={row.revision}
                className="flex items-center justify-between gap-3 rounded border border-line p-2"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium">
                    {t("Revision {count}", { count: row.revision })}
                  </div>
                  <time dateTime={row.createdAt} className="text-xs text-fg-muted">
                    {new Date(row.createdAt).toLocaleString()}
                  </time>
                </div>
                <button
                  type="button"
                  onClick={() => void open(row.revision)}
                  disabled={opening !== undefined}
                  aria-label={t("Open revision {count}", { count: row.revision })}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded border border-line-strong px-2 py-1 text-sm hover:bg-surface-raised disabled:opacity-40"
                >
                  {opening === row.revision ? (
                    <LoaderCircle className="h-3 w-3 animate-spin" />
                  ) : null}
                  {t("Open")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
