"use client";

import { NodeResizer } from "@xyflow/react";
import { snapPositionToGrid, snapSizeUpToGrid } from "@/lib/board-grid";

/** The selected card's four resize grips. The plan is written once on release. */
export function CardResizer({
  selected,
  disabled,
  minWidth,
  minHeight,
  onResize,
  onResizeDraft,
}: {
  selected?: boolean;
  disabled?: boolean;
  minWidth: number;
  minHeight: number;
  onResizeDraft?: (params: { x: number; y: number; width: number; height: number }) => void;
  onResize: (frame: {
    position: { x: number; y: number };
    size: { width: number; height: number };
  }) => void;
}) {
  return (
    <NodeResizer
      isVisible={Boolean(selected && !disabled)}
      minWidth={minWidth}
      minHeight={minHeight}
      lineStyle={{ borderColor: "#22d3ee" }}
      handleStyle={{
        width: 16,
        height: 16,
        borderRadius: 0,
        backgroundColor: "#22d3ee",
        border: "1px solid #0e7490",
        // Card content and port controls must not steal the grip's pointer.
        zIndex: 50,
      }}
      onResize={(_, params) => onResizeDraft?.(params)}
      onResizeEnd={(_, params) =>
        onResize({
          position: snapPositionToGrid({ x: params.x, y: params.y }),
          size: {
            width: snapSizeUpToGrid(params.width),
            height: snapSizeUpToGrid(params.height),
          },
        })
      }
    />
  );
}
