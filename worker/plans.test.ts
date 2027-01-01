import { describe, expect, it, vi } from "vitest";
import { handlePlans, type PlanEnv } from "./plans";
import type { D1Database, D1Statement } from "./d1";
import { DEFAULT_SITE_ORIGIN } from "./http";
import type { R2Bucket } from "./r2";

interface PlanRow {
  id: string;
  owner_id: string;
  short_id: string;
  name: string;
  current_revision: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface RevisionRow {
  plan_id: string;
  revision: number;
  object_key: string;
  created_at: number;
}

class FakeD1 implements D1Database {
  users = new Map<string, { id: string; username: string }>();
  sessions = new Map<string, { token_hash: string; user_id: string; expires_at: number }>();
  plans = new Map<string, PlanRow>();
  revisions = new Map<string, RevisionRow>();

  prepare(query: string): D1Statement {
    let values: unknown[] = [];
    const execute = (mode: "first" | "all" | "run"): unknown => {
      if (query.includes("JOIN users")) {
        const session = this.sessions.get(values[0] as string);
        const user = session ? this.users.get(session.user_id) : undefined;
        return session && user && session.expires_at > Number(values[1]) ? user : null;
      }
      if (query.startsWith("INSERT INTO plans")) {
        const [id, ownerId, shortId, name, revision, createdAt, updatedAt, deletedAt] = values as [
          string,
          string,
          string,
          string,
          number,
          number,
          number,
          number | null,
        ];
        if (
          this.plans.has(id) ||
          [...this.plans.values()].some((row) => row.short_id === shortId)
        ) {
          throw new Error("UNIQUE constraint failed: plans.short_id");
        }
        this.plans.set(id, {
          id,
          owner_id: ownerId,
          short_id: shortId,
          name,
          current_revision: revision,
          created_at: createdAt,
          updated_at: updatedAt,
          deleted_at: deletedAt,
        });
        return undefined;
      }
      if (query.startsWith("INSERT INTO plan_revisions")) {
        const [planId, revision, objectKey, createdAt] = values as [string, number, string, number];
        const key = `${planId}:${revision}`;
        if (
          this.revisions.has(key) ||
          [...this.revisions.values()].some((row) => row.object_key === objectKey)
        ) {
          throw new Error(
            "UNIQUE constraint failed: plan_revisions.plan_id, plan_revisions.revision",
          );
        }
        this.revisions.set(key, {
          plan_id: planId,
          revision,
          object_key: objectKey,
          created_at: createdAt,
        });
        return undefined;
      }
      if (
        query.startsWith("SELECT plan_id, revision, object_key, created_at FROM plan_revisions")
      ) {
        const rows = [...this.revisions.values()].filter((row) => row.plan_id === values[0]);
        if (query.includes("AND revision")) {
          return rows.find((row) => row.revision === Number(values[1])) ?? null;
        }
        return rows.sort((a, b) => b.revision - a.revision);
      }
      if (query.startsWith("SELECT object_key FROM plan_revisions")) {
        return (
          [...this.revisions.values()].find(
            (row) => row.plan_id === values[0] && row.revision === Number(values[1]),
          ) ?? null
        );
      }
      if (query.startsWith("SELECT 1 FROM plans WHERE short_id")) {
        return [...this.plans.values()].some((row) => row.short_id === values[0])
          ? { ok: 1 }
          : null;
      }
      if (query.includes("FROM plans WHERE owner_id")) {
        return [...this.plans.values()]
          .filter((row) => row.owner_id === values[0] && row.deleted_at === null)
          .sort((a, b) => b.updated_at - a.updated_at);
      }
      if (query.includes("FROM plans WHERE id = ? AND owner_id")) {
        return (
          [...this.plans.values()].find(
            (row) => row.id === values[0] && row.owner_id === values[1] && row.deleted_at === null,
          ) ?? null
        );
      }
      if (query.includes("FROM plans WHERE short_id = ? AND deleted_at")) {
        return (
          [...this.plans.values()].find(
            (row) => row.short_id === values[0] && row.deleted_at === null,
          ) ?? null
        );
      }
      if (query.startsWith("UPDATE plans SET deleted_at")) {
        const row = this.plans.get(values[1] as string);
        if (row && row.owner_id === values[2]) {
          row.deleted_at = Number(values[0]);
        }
        return undefined;
      }
      if (query.startsWith("UPDATE plans SET name")) {
        const row = this.plans.get(values[3] as string);
        if (row && row.owner_id === values[4] && row.deleted_at === null) {
          row.name = values[0] as string;
          row.current_revision = Number(values[1]);
          row.updated_at = Number(values[2]);
        }
        return undefined;
      }
      throw new Error(`Unexpected query: ${query}`);
    };
    const statement: D1Statement = {
      bind(...bindValues) {
        values = bindValues;
        return statement;
      },
      async first<T>() {
        return (await execute("first")) as T | null;
      },
      async all<T>() {
        return { results: (await execute("all")) as T[] };
      },
      async run() {
        return execute("run");
      },
    };
    return statement;
  }

  async batch(statements: D1Statement[]): Promise<unknown[]> {
    const plans = new Map(this.plans);
    const revisions = new Map(this.revisions);
    try {
      for (const statement of statements) {
        await statement.run();
      }
      return [];
    } catch (error) {
      this.plans = plans;
      this.revisions = revisions;
      throw error;
    }
  }
}

class FakeR2 implements R2Bucket {
  objects = new Map<string, string>();

  async get(key: string) {
    const value = this.objects.get(key);
    return value === undefined ? null : { key, text: async () => value };
  }

  async put(key: string, value: string | Uint8Array | ArrayBuffer) {
    this.objects.set(key, typeof value === "string" ? value : new TextDecoder().decode(value));
  }

  async delete(key: string) {
    this.objects.delete(key);
  }
}

function limiter() {
  return { limit: vi.fn(async () => ({ success: true })) };
}

function makeEnv() {
  const db = new FakeD1();
  const r2 = new FakeR2();
  const perIp = limiter();
  const global = limiter();
  const env: PlanEnv = {
    DB: db,
    PLANS: r2,
    PLAN_LIMIT_PER_IP: perIp,
    PLAN_LIMIT_GLOBAL: global,
    SITE_ORIGIN: DEFAULT_SITE_ORIGIN,
  };
  return { env, db, r2, perIp, global };
}

async function seedSession(db: FakeD1): Promise<string> {
  const token = "session-token";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  db.users.set("user-1", { id: "user-1", username: "alice" });
  db.sessions.set(hash, { token_hash: hash, user_id: "user-1", expires_at: Date.now() + 60_000 });
  return `gtnh_session=${token}`;
}

function request(path: string, method: string, body?: unknown, cookie?: string) {
  const headers: Record<string, string> = {
    Origin: DEFAULT_SITE_ORIGIN,
    "CF-Connecting-IP": "203.0.113.9",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (cookie) {
    headers.Cookie = cookie;
  }
  return new Request(`https://gtnhplanretro.tfaluc.com${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const project = {
  schemaVersion: 1,
  id: "plan-1",
  name: "Test plan",
  recipes: [],
  nodes: [],
  edges: [],
  fuelProfiles: [],
};

describe("hosted plans", () => {
  it("creates, lists, updates, shares, and deletes a plan", async () => {
    const { env, db, r2 } = makeEnv();
    const cookie = await seedSession(db);
    const designId = "11111111-1111-4111-8111-111111111111";
    const created = await handlePlans(
      request("/api/plans", "POST", { id: designId, name: "My plan", plan: project }, cookie),
      env,
    );
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.plan.id).toBe(designId);
    expect(createdBody.plan.shortId).toHaveLength(12);
    expect(createdBody.plan.revision).toBe(1);
    expect(db.plans.size).toBe(1);
    expect(r2.objects.size).toBe(1);

    const id = createdBody.plan.id as string;
    const shortId = createdBody.plan.shortId as string;
    const listed = await handlePlans(request("/api/plans", "GET", undefined, cookie), env);
    expect(listed.status).toBe(200);
    expect((await listed.json()).plans).toHaveLength(1);

    const updated = await handlePlans(
      request(`/api/plans/${id}`, "PUT", { plan: { ...project, name: "Ignored" } }, cookie),
      env,
    );
    expect(updated.status).toBe(200);
    expect((await updated.json()).plan.revision).toBe(2);
    expect(r2.objects.size).toBe(2);

    const shared = await handlePlans(request(`/api/plans/shared/${shortId}`, "GET"), env);
    expect(shared.status).toBe(200);
    const sharedBody = await shared.json();
    expect(sharedBody.plan.shortId).toBe(shortId);
    expect(sharedBody.project.name).toBe("My plan");

    const deleted = await handlePlans(
      request(`/api/plans/${id}`, "DELETE", undefined, cookie),
      env,
    );
    expect(deleted.status).toBe(200);
    expect((await handlePlans(request(`/api/plans/shared/${shortId}`, "GET"), env)).status).toBe(
      404,
    );
  });

  it("lists and reads owned revisions", async () => {
    const { env, db } = makeEnv();
    const cookie = await seedSession(db);
    const id = "22222222-2222-4222-8222-222222222222";
    const created = await handlePlans(
      request("/api/plans", "POST", { id, name: "First", plan: project }, cookie),
      env,
    );
    expect(created.status).toBe(201);
    const updated = await handlePlans(
      request(
        `/api/plans/${id}`,
        "PUT",
        { name: "Second", plan: { ...project, name: "Second" } },
        cookie,
      ),
      env,
    );
    expect(updated.status).toBe(200);

    const listed = await handlePlans(
      request(`/api/plans/${id}/revisions`, "GET", undefined, cookie),
      env,
    );
    expect(listed.status).toBe(200);
    expect(
      (await listed.json()).revisions.map((row: { revision: number }) => row.revision),
    ).toEqual([2, 1]);

    const first = await handlePlans(
      request(`/api/plans/${id}/revisions/1`, "GET", undefined, cookie),
      env,
    );
    expect(first.status).toBe(200);
    expect((await first.json()).project.name).toBe("First");
    const second = await handlePlans(
      request(`/api/plans/${id}/revisions/2`, "GET", undefined, cookie),
      env,
    );
    expect(second.status).toBe(200);
    expect((await second.json()).project.name).toBe("Second");
    expect(
      (await handlePlans(request(`/api/plans/${id}/revisions/99`, "GET", undefined, cookie), env))
        .status,
    ).toBe(404);
    expect((await handlePlans(request(`/api/plans/${id}/revisions`, "GET"), env)).status).toBe(401);
  });

  it("requires a session and rejects invalid plans", async () => {
    const { env, db } = makeEnv();
    const anonymous = await handlePlans(request("/api/plans", "POST", { plan: project }), env);
    expect(anonymous.status).toBe(401);
    const cookie = await seedSession(db);
    const invalid = await handlePlans(
      request("/api/plans", "POST", { plan: { ...project, nodes: "not-an-array" } }, cookie),
      env,
    );
    expect(invalid.status).toBe(400);
    expect(db.plans.size).toBe(0);
  });

  it("uses the plan rate limits", async () => {
    const { env, db, perIp } = makeEnv();
    perIp.limit.mockResolvedValue({ success: false });
    const cookie = await seedSession(db);
    const response = await handlePlans(request("/api/plans", "GET", undefined, cookie), env);
    expect(response.status).toBe(429);
  });
});
