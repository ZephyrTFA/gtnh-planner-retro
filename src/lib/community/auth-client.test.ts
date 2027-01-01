import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchCurrentUser, loginCommunityUser } from "./client";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

describe("hosted account client", () => {
  it("unwraps the Worker session response", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ ok: true, user: { id: "user-1", username: "alice" } }),
    );
    await expect(fetchCurrentUser()).resolves.toEqual({ id: "user-1", username: "alice" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/me");
  });

  it("treats an unavailable session as signed out", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(fetchCurrentUser()).resolves.toBeUndefined();
  });

  it("sends the Turnstile token and unwraps login", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ ok: true, user: { id: "user-1", username: "alice" } }),
    );
    await expect(loginCommunityUser("alice", "password", "token-1")).resolves.toEqual({
      id: "user-1",
      username: "alice",
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/login");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ username: "alice", password: "password", turnstileToken: "token-1" }),
    );
  });
});
