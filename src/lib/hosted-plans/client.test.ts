import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostedPlan,
  getHostedPlanRevision,
  hostedPlanLink,
  listHostedPlanRevisions,
  updateHostedPlan,
} from "./client";

const fetchMock = vi.fn<typeof fetch>();
const project = {
  schemaVersion: 1,
  id: "plan-1",
  name: "Test plan",
  recipes: [],
  nodes: [],
  edges: [],
  fuelProfiles: [],
} as never;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

describe("hosted plan client", () => {
  it("creates and updates plans with the shared request shape", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        Response.json({ ok: true, plan: { id: "plan-id", shortId: "abcdefghijkl" } }),
      ),
    );
    await createHostedPlan(project);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ name: "Test plan", plan: project }),
    );

    await updateHostedPlan("plan-id", project, "Renamed");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/plans/plan-id");
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({ name: "Renamed", plan: project }),
    );
  });

  it("uses the supplied design id when creating", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        Response.json({ ok: true, plan: { id: "design-1", shortId: "abcdefghijkl" } }),
      ),
    );
    await createHostedPlan(project, undefined, "design-1");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ id: "design-1", name: "Test plan", plan: project }),
    );
  });

  it("lists revisions and reads a revision project", async () => {
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/revisions")) {
        return Promise.resolve(
          Response.json({
            ok: true,
            revisions: [{ revision: 2, createdAt: "2027-01-01T00:00:00.000Z" }],
          }),
        );
      }
      return Promise.resolve(
        Response.json({
          ok: true,
          revision: { revision: 1, createdAt: "2027-01-01T00:00:00.000Z" },
          project,
        }),
      );
    });
    await expect(listHostedPlanRevisions("plan-id")).resolves.toEqual([
      { revision: 2, createdAt: "2027-01-01T00:00:00.000Z" },
    ]);
    await expect(getHostedPlanRevision("plan-id", 1)).resolves.toEqual({
      revision: { revision: 1, createdAt: "2027-01-01T00:00:00.000Z" },
      project,
    });
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/plans/plan-id/revisions",
      "/api/plans/plan-id/revisions/1",
    ]);
  });

  it("builds short links and preserves API error statuses", async () => {
    expect(hostedPlanLink("abc123", "https://example.test")).toBe(
      "https://example.test/?plan=abc123",
    );
    fetchMock.mockResolvedValue(
      Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
    );
    await expect(createHostedPlan(project)).rejects.toMatchObject({
      status: 401,
      message: "unauthorized",
    });
  });
});
