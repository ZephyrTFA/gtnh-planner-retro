import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database, D1Statement } from "./d1";
import { DEFAULT_SITE_ORIGIN } from "./http";
import type { R2Bucket } from "./r2";

const mocks = vi.hoisted(() => ({
  handlePlans: vi.fn(),
  readProject: vi.fn(),
  parseProject: vi.fn((value: unknown) => value),
}));

vi.mock("./plans", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./plans")>();
  return {
    ...actual,
    handlePlans: mocks.handlePlans,
    readProject: mocks.readProject,
    parseProject: mocks.parseProject,
  };
});

import { handleLibrary, type LibraryEnv } from "./library";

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
interface MetaRow {
  icon: string | null;
  folder_id: string | null;
  closed: number;
  favorite: number;
  order: number | null;
  community_plan_id: string | null;
  updated_at: number;
}
interface FolderRow {
  id: string;
  owner_id: string;
  name: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

class FakeD1 implements D1Database {
  users = new Map<string, { id: string; username: string }>();
  sessions = new Map<string, { token_hash: string; user_id: string; expires_at: number }>();
  plans = new Map<string, PlanRow>();
  meta = new Map<string, MetaRow>();
  folders = new Map<string, FolderRow>();

  private merged(row: PlanRow) {
    const meta = this.meta.get(row.id);
    return {
      ...row,
      meta_icon: meta?.icon ?? null,
      meta_folder_id: meta?.folder_id ?? null,
      meta_closed: meta?.closed ?? null,
      meta_favorite: meta?.favorite ?? null,
      meta_order: meta?.order ?? null,
      meta_community_plan_id: meta?.community_plan_id ?? null,
      meta_updated_at: meta?.updated_at ?? null,
    };
  }

  prepare(query: string): D1Statement {
    let values: unknown[] = [];
    const execute = (): unknown => {
      if (query.includes("JOIN users")) {
        const session = this.sessions.get(values[0] as string);
        const user = session ? this.users.get(session.user_id) : undefined;
        return session && user && session.expires_at > Number(values[1]) ? user : null;
      }
      if (query.includes("FROM plans LEFT JOIN")) {
        if (query.includes("WHERE plans.id")) {
          const row = this.plans.get(values[0] as string);
          return row && row.owner_id === values[1] ? this.merged(row) : null;
        }
        return [...this.plans.values()]
          .filter((row) => row.owner_id === values[0])
          .sort((a, b) => b.updated_at - a.updated_at)
          .map((row) => this.merged(row));
      }
      if (query.startsWith("SELECT * FROM library_folders WHERE id")) {
        const row = this.folders.get(values[0] as string);
        return row && row.owner_id === values[1] ? row : null;
      }
      if (query.startsWith("SELECT * FROM library_folders WHERE owner_id")) {
        return [...this.folders.values()].filter((row) => row.owner_id === values[0]);
      }
      if (query.startsWith("SELECT 1 FROM library_folders")) {
        const row = this.folders.get(values[0] as string);
        return row && row.owner_id === values[1] && row.deleted_at === null ? { ok: 1 } : null;
      }
      if (query.startsWith("INSERT INTO library_folders")) {
        const [id, ownerId, name, createdAt, updatedAt] = values as [
          string,
          string,
          string,
          number,
          number,
        ];
        this.folders.set(id, {
          id,
          owner_id: ownerId,
          name,
          created_at: createdAt,
          updated_at: updatedAt,
          deleted_at: null,
        });
        return undefined;
      }
      if (query.startsWith("UPDATE library_folders SET name")) {
        const [name, updatedAt, id, ownerId] = values as [string, number, string, string];
        const row = this.folders.get(id);
        if (row && row.owner_id === ownerId)
          Object.assign(row, { name, updated_at: updatedAt, deleted_at: null });
        return undefined;
      }
      if (query.startsWith("UPDATE library_folders SET deleted_at")) {
        const [deletedAt, updatedAt, id, ownerId] = values as [number, number, string, string];
        const row = this.folders.get(id);
        if (row && row.owner_id === ownerId)
          Object.assign(row, { deleted_at: deletedAt, updated_at: updatedAt });
        return undefined;
      }
      if (query.startsWith("INSERT INTO library_design_meta")) {
        const [planId, icon, folderId, closed, favorite, order, communityPlanId, updatedAt] =
          values as [
            string,
            string | null,
            string | null,
            number,
            number,
            number | null,
            string | null,
            number,
          ];
        this.meta.set(planId, {
          icon,
          folder_id: folderId,
          closed,
          favorite,
          order,
          community_plan_id: communityPlanId,
          updated_at: updatedAt,
        });
        return undefined;
      }
      if (query.startsWith("UPDATE library_design_meta SET updated_at")) {
        const [updatedAt, planId] = values as [number, string];
        const row = this.meta.get(planId);
        if (row) row.updated_at = updatedAt;
        return undefined;
      }
      if (query.startsWith("UPDATE plans SET name")) {
        const [name, id, ownerId] = values as [string, string, string];
        const row = this.plans.get(id);
        if (row && row.owner_id === ownerId) row.name = name;
        return undefined;
      }
      if (query.startsWith("UPDATE plans SET deleted_at = NULL")) {
        const [id, ownerId] = values as [string, string];
        const row = this.plans.get(id);
        if (row && row.owner_id === ownerId) row.deleted_at = null;
        return undefined;
      }
      if (query.startsWith("UPDATE plans SET deleted_at = ?")) {
        const [deletedAt, id, ownerId] = values as [number, string, string];
        const row = this.plans.get(id);
        if (row && row.owner_id === ownerId) row.deleted_at = deletedAt;
        return undefined;
      }
      if (query.startsWith("UPDATE plans SET created_at")) {
        const [createdAt, updatedAt, id, ownerId] = values as [number, number, string, string];
        const row = this.plans.get(id);
        if (row && row.owner_id === ownerId)
          Object.assign(row, { created_at: createdAt, updated_at: updatedAt });
        return undefined;
      }
      if (query.startsWith("UPDATE plans SET updated_at")) {
        const [updatedAt, id, ownerId] = values as [number, string, string];
        const row = this.plans.get(id);
        if (row && row.owner_id === ownerId) row.updated_at = updatedAt;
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
        return (await execute()) as T | null;
      },
      async all<T>() {
        return { results: (await execute()) as T[] };
      },
      async run() {
        return execute();
      },
    };
    return statement;
  }

  async batch(statements: D1Statement[]): Promise<unknown[]> {
    for (const statement of statements) await statement.run();
    return [];
  }
}

class FakeR2 implements R2Bucket {
  async get() {
    return null;
  }
  async put() {
    return undefined;
  }
  async delete() {
    return undefined;
  }
}

const limiter = () => ({ limit: vi.fn(async () => ({ success: true })) });
const T0 = "2026-09-01T00:00:00.000Z";
const T1 = "2026-09-01T01:00:00.000Z";
const T2 = "2026-09-01T02:00:00.000Z";
const project = {
  schemaVersion: 1,
  id: "plan-1",
  name: "Synced plan",
  recipes: [],
  nodes: [],
  edges: [],
  fuelProfiles: [],
};

function makeEnv() {
  const db = new FakeD1();
  const env: LibraryEnv = {
    DB: db,
    PLANS: new FakeR2(),
    PLAN_LIMIT_PER_IP: limiter(),
    PLAN_LIMIT_GLOBAL: limiter(),
    LIBRARY_LIMIT_PER_IP: limiter(),
    LIBRARY_LIMIT_GLOBAL: limiter(),
    SITE_ORIGIN: DEFAULT_SITE_ORIGIN,
  };
  return { db, env };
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
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  return new Request(`https://gtnhplanretro.tfaluc.com${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function designBody(extra: Record<string, unknown> = {}) {
  return {
    name: "Synced plan",
    icon: null,
    folderId: null,
    closed: false,
    favorite: false,
    order: null,
    communityPlanId: null,
    createdAt: T0,
    updatedAt: T1,
    planUpdatedAt: T1,
    plan: project,
    ...extra,
  };
}

function mockPlanWrite(db: FakeD1) {
  mocks.handlePlans.mockImplementation(async (input: Request) => {
    const body = (await input.json()) as { id: string; name: string };
    const existing = db.plans.get(body.id);
    const now = Date.now();
    if (existing) {
      Object.assign(existing, {
        name: body.name,
        current_revision: existing.current_revision + 1,
        updated_at: now,
      });
    } else {
      db.plans.set(body.id, {
        id: body.id,
        owner_id: "user-1",
        short_id: "abcdefghijkl",
        name: body.name,
        current_revision: 1,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.parseProject.mockImplementation((value: unknown) => value);
});

describe("hosted library routes", () => {
  it("creates a synced design and lists it with its metadata", async () => {
    const { db, env } = makeEnv();
    const cookie = await seedSession(db);
    mockPlanWrite(db);
    const response = await handleLibrary(
      request("/api/library/designs/design-1", "PUT", designBody(), cookie),
      env,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.design.id).toBe("design-1");
    expect(body.design.name).toBe("Synced plan");
    expect(mocks.handlePlans).toHaveBeenCalledTimes(1);

    const listed = await handleLibrary(request("/api/library", "GET", undefined, cookie), env);
    const listBody = await listed.json();
    expect(listBody.designs).toHaveLength(1);
    expect(listBody.designs[0].id).toBe("design-1");
  });

  it("updates metadata without writing another plan revision", async () => {
    const { db, env } = makeEnv();
    const cookie = await seedSession(db);
    mockPlanWrite(db);
    await handleLibrary(request("/api/library/designs/design-1", "PUT", designBody(), cookie), env);
    mocks.handlePlans.mockClear();
    const response = await handleLibrary(
      request(
        "/api/library/designs/design-1",
        "PUT",
        designBody({ name: "Renamed plan", updatedAt: T2, plan: undefined }),
        cookie,
      ),
      env,
    );
    const body = await response.json();
    expect(body.design.name).toBe("Renamed plan");
    expect(body.design.updatedAt).toBe(T2);
    expect(body.design.planUpdatedAt).toBe(T1);
    expect(mocks.handlePlans).not.toHaveBeenCalled();
  });

  it("returns behind when the account has a newer design", async () => {
    const { db, env } = makeEnv();
    const cookie = await seedSession(db);
    db.plans.set("design-1", {
      id: "design-1",
      owner_id: "user-1",
      short_id: "abcdefghijkl",
      name: "Remote",
      current_revision: 1,
      created_at: Date.parse(T0),
      updated_at: Date.parse(T2),
      deleted_at: null,
    });
    db.meta.set("design-1", {
      icon: null,
      folder_id: null,
      closed: 0,
      favorite: 0,
      order: null,
      community_plan_id: null,
      updated_at: Date.parse(T2),
    });
    const response = await handleLibrary(
      request("/api/library/designs/design-1", "PUT", designBody(), cookie),
      env,
    );
    const body = await response.json();
    expect(body.behind).toBe(true);
    expect(body.design.name).toBe("Remote");
    expect(mocks.handlePlans).not.toHaveBeenCalled();
  });

  it("treats deleting an unknown design as already deleted", async () => {
    const { db, env } = makeEnv();
    const cookie = await seedSession(db);
    const response = await handleLibrary(
      request("/api/library/designs/not-synced", "DELETE", undefined, cookie),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("syncs folders and returns design and folder tombstones", async () => {
    const { db, env } = makeEnv();
    const cookie = await seedSession(db);
    mockPlanWrite(db);
    await handleLibrary(request("/api/library/designs/design-1", "PUT", designBody(), cookie), env);
    const folderBody = { name: "Collection", createdAt: T0, updatedAt: T1 };
    await handleLibrary(request("/api/library/folders/folder-1", "PUT", folderBody, cookie), env);
    await handleLibrary(request("/api/library/folders/folder-1", "DELETE", undefined, cookie), env);
    await handleLibrary(request("/api/library/designs/design-1", "DELETE", undefined, cookie), env);
    const listed = await handleLibrary(request("/api/library", "GET", undefined, cookie), env);
    const body = await listed.json();
    expect(body.folders[0].deletedAt).not.toBeNull();
    expect(body.designs[0].deletedAt).not.toBeNull();
  });
});
