"use client";

import { useT } from "@/lib/i18n";

export function CardAttachmentLabel({
  parentId,
  masterName,
}: {
  parentId?: string;
  masterName?: string;
}) {
  const t = useT();
  if (!parentId || !masterName) return null;
  const label = t("Master: {master}", { master: masterName });
  return (
    <span
      data-card-master={parentId}
      className="pointer-events-none absolute left-0 top-0 z-[60] max-w-full -translate-y-full truncate border border-cyan-500 bg-[#101318] px-1 py-0.5 text-[10px] leading-3 text-white"
      title={label}
    >
      {label}
    </span>
  );
}
