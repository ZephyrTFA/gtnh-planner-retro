// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  open: vi.fn(),
}));

vi.mock("@/lib/hosted-plans/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/hosted-plans/client")>();
  return { ...actual, listHostedPlanRevisions: mocks.list };
});
vi.mock("@/lib/hosted-plans/open-revision", () => ({ openHostedPlanRevision: mocks.open }));

import { HostedPlanRequestError } from "@/lib/hosted-plans/client";
import { HostedPlanHistoryDialog } from "./HostedPlanHistoryDialog";

beforeEach(() => {
  mocks.list.mockReset();
  mocks.open.mockReset();
  mocks.open.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
});

describe("HostedPlanHistoryDialog", () => {
  it("lists revisions and opens the selected one", async () => {
    mocks.list.mockResolvedValue([
      { revision: 2, createdAt: "2027-01-01T00:00:00.000Z" },
      { revision: 1, createdAt: "2026-12-31T00:00:00.000Z" },
    ]);
    const onClose = vi.fn();
    render(<HostedPlanHistoryDialog planId="plan-id" onClose={onClose} />);
    expect(await screen.findByText("Revision 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open revision 2" }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith("plan-id", 2));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("shows an empty state when the plan has no hosted history", async () => {
    mocks.list.mockRejectedValue(new HostedPlanRequestError("not-found", 404));
    render(<HostedPlanHistoryDialog planId="plan-id" onClose={vi.fn()} />);
    expect(await screen.findByText("No hosted history.")).toBeTruthy();
  });
});
