import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHostedPlan, hostedPlanLink, updateHostedPlan } from "./client";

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
