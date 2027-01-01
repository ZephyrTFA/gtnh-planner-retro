import { describe, expect, it, vi } from "vitest";
import { handleCommunity, type CommunityEnv } from "./community";
import type { D1Database, D1Statement } from "./d1";
import { DEFAULT_SITE_ORIGIN } from "./http";
import type { R2Bucket } from "./r2";

class FakeD1 implements D1Database {
  users = new Map<string, { id: string; username: string }>();
  sessions = new Map<string, { token_hash: string; user_id: string; expires_at: number }>();
  plans = new Map<string, Record<string, any>>();
  votes = new Map<
    string,
    { plan_id: string; voter_key: string; value: 1 | -1; created_at: number }
  >();
  comments = new Map<string, Record<string, any>>();
  events: Record<string, unknown>[] = [];

  prepare(query: string): D1Statement {
    let values: unknown[] = [];
    const execute = (): unknown => {
      if (query.includes("JOIN users")) {
        const session = this.sessions.get(values[0] as string);
        const user = session ? this.users.get(session.user_id) : undefined;
        return session && user && session.expires_at > Number(values[1]) ? user : null;
      }
      if (query.startsWith("SELECT * FROM community_plans WHERE id = ?")) {
        return this.plans.get(values[0] as string) ?? null;
      }
      if (query.startsWith("SELECT * FROM community_plans WHERE deleted_at IS NULL")) {
        const mine = query.includes("AND author_id = ?");
        return [...this.plans.values()]
          .filter(
            (row) =>
              row.deleted_at === null && (mine ? row.author_id === values[0] : row.is_public === 1),
          )
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, 1000);
      }
      if (query.startsWith("SELECT DISTINCT game_version")) {
        return [
          ...new Set(
            [...this.plans.values()]
              .filter((row) => row.deleted_at === null && row.is_public === 1 && row.game_version)
              .map((row) => row.game_version),
          ),
        ]
          .sort()
          .reverse()
          .map((game_version) => ({ game_version }));
      }
      if (query.startsWith("INSERT INTO community_plans")) {
        const [
          id,
          name,
          description,
          gameVersion,
          datasetVersion,
          planKey,
          needs,
          outputs,
          totalEuT,
          machineCount,
          nodeCount,
          storageCount,
          edgeCount,
          highestTier,
          highestTierIndex,
          uploaderKey,
          authorId,
          authorName,
          icon,
          tags,
          tagsText,
          statsVersion,
          lastActivityAt,
          createdAt,
          updatedAt,
        ] = values;
        this.plans.set(id as string, {
          id,
          name,
          description,
          game_version: gameVersion,
          dataset_version: datasetVersion,
          plan_key: planKey,
          thumbnail_data_url: null,
          needs,
          outputs,
          total_eu_t: totalEuT,
          machine_count: machineCount,
          node_count: nodeCount,
          storage_count: storageCount,
          edge_count: edgeCount,
          highest_tier: highestTier,
          highest_tier_index: highestTierIndex,
          upvotes: 0,
          downvotes: 0,
          score: 0,
          downloads: 0,
          views: 0,
          uploader_key: uploaderKey,
          author_id: authorId,
          author_name: authorName,
          is_public: 1,
          icon,
          tags,
          tags_text: tagsText,
          stats_version: statsVersion,
          comment_count: 0,
          last_comment_at: null,
          last_activity_at: lastActivityAt,
          created_at: createdAt,
          updated_at: updatedAt,
          deleted_at: null,
        });
        return undefined;
      }
      if (query.startsWith("UPDATE community_plans SET")) {
        const row = this.plans.get(values.at(-1) as string);
        if (!row) return undefined;
        if (query.includes("views = views + 1")) row.views += 1;
        else if (query.includes("downloads = downloads + 1")) row.downloads += 1;
        else if (query.includes("deleted_at = ?")) {
          row.deleted_at = values[0];
          row.is_public = 0;
        } else if (query.includes("comment_count = comment_count + 1")) {
          row.comment_count += 1;
          row.last_comment_at = values[0];
          row.last_activity_at = values[1];
        } else {
          const set = query.slice(query.indexOf("SET") + 3, query.indexOf(" WHERE"));
          const assignments = set.split(",").map((part) => part.trim().split(" = ")[0]);
          assignments.forEach((column, index) => {
            if (query.includes(`${column} = ?`)) row[column] = values[index];
          });
        }
        return undefined;
      }
      if (query.startsWith("INSERT INTO community_votes")) {
        const [planId, voterKey, value, createdAt] = values as [string, string, 1 | -1, number];
        this.votes.set(`${planId}:${voterKey}`, {
          plan_id: planId,
          voter_key: voterKey,
          value,
          created_at: createdAt,
        });
        return undefined;
      }
      if (query.startsWith("DELETE FROM community_votes")) {
        this.votes.delete(`${values[0]}:${values[1]}`);
        return undefined;
      }
      if (query.startsWith("SELECT value FROM community_votes")) {
        return this.votes.get(`${values[0]}:${values[1]}`) ?? null;
      }
      if (query.startsWith("SELECT plan_id, value FROM community_votes")) {
        return [...this.votes.values()]
          .filter(
            (vote) =>
              vote.voter_key === values[0] && (values.length < 2 || vote.plan_id === values[1]),
          )
          .map(({ plan_id, value }) => ({ plan_id, value }));
      }
      if (query.startsWith("SELECT COALESCE(SUM")) {
        const votes = [...this.votes.values()].filter((vote) => vote.plan_id === values[0]);
        return {
          upvotes: votes.filter((vote) => vote.value === 1).length,
          downvotes: votes.filter((vote) => vote.value === -1).length,
        };
      }
      if (query.startsWith("INSERT INTO community_comments")) {
        const [id, planId, authorId, authorName, body, createdAt] = values;
        this.comments.set(id as string, {
          id,
          plan_id: planId,
          author_id: authorId,
          author_name: authorName,
          body,
          created_at: createdAt,
          deleted_at: null,
        });
        return undefined;
      }
      if (query.startsWith("SELECT * FROM community_comments WHERE plan_id = ?")) {
        return [...this.comments.values()]
          .filter((comment) => comment.plan_id === values[0] && comment.deleted_at === null)
          .sort((a, b) => a.created_at - b.created_at);
      }
      if (query.startsWith("SELECT * FROM community_comments WHERE id = ?")) {
        return this.comments.get(values[0] as string) ?? null;
      }
      if (query.startsWith("UPDATE community_comments SET deleted_at")) {
        const comment = this.comments.get(values[1] as string);
        if (comment) comment.deleted_at = values[0];
        return undefined;
      }
      if (query.startsWith("SELECT COUNT(*) AS count")) {
        const comments = [...this.comments.values()].filter(
          (comment) => comment.plan_id === values[0] && comment.deleted_at === null,
        );
        return {
          count: comments.length,
          latest: comments.length
            ? Math.max(...comments.map((comment) => comment.created_at))
            : null,
        };
      }
      if (query.startsWith("INSERT INTO community_events")) {
        this.events.push({ actor_key: values[0], action: values[1], created_at: values[2] });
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
        const result = execute();
        return (Array.isArray(result) ? result[0] : (result ?? null)) as T | null;
      },
      async all<T>() {
        const result = execute();
        return { results: (Array.isArray(result) ? result : result ? [result] : []) as T[] };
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
  const env: CommunityEnv = {
    DB: db,
    COMMUNITY_DB: db,
    PLANS: r2,
    PLAN_LIMIT_PER_IP: perIp,
    PLAN_LIMIT_GLOBAL: global,
    COMMUNITY_LIMIT_PER_IP: perIp,
    COMMUNITY_LIMIT_GLOBAL: global,
    SITE_ORIGIN: DEFAULT_SITE_ORIGIN,
  };
  return { env, db, r2 };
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

const project = {
  schemaVersion: 1,
  id: "plan-1",
  name: "Test plan",
  recipes: [],
  nodes: [
    {
      id: "node-1",
      recipeId: "recipe-1",
      machineCount: 1,
      parallel: 1,
      overclockTier: "LV",
      enabled: true,
      position: { x: 0, y: 0 },
    },
  ],
  storages: [],
  edges: [],
  fuelProfiles: [],
};

const upload = {
  name: "Community plan",
  description: "A shared test plan",
  gameVersion: "2.9.3",
  datasetVersionId: "stable-2.9.3",
  deviceId: "device-1",
  plan: project,
  tags: ["Test", "test"],
};

describe("community hub Worker", () => {
  it("lists an empty public hub", async () => {
    const { env } = makeEnv();
    const response = await handleCommunity(
      request("/api/community/plans?deviceId=device-1", "GET"),
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      plans: [],
      total: 0,
      page: 1,
      pageSize: 48,
      gameVersions: [],
    });
  });

  it("uploads, lists, downloads, votes, and comments", async () => {
    const { env, db, r2 } = makeEnv();
    const cookie = await seedSession(db);
    const created = await handleCommunity(
      request("/api/community/plans", "POST", upload, cookie),
      env,
    );
    expect(created.status).toBe(201);
    const id = (await created.json()).id as string;
    expect(db.plans.size).toBe(1);
    expect(r2.objects.size).toBe(1);

    const listed = await handleCommunity(
      request("/api/community/plans?deviceId=device-1", "GET"),
      env,
    );
    expect((await listed.json()).plans).toHaveLength(1);
    const detail = await handleCommunity(
      request(`/api/community/plans/${id}?deviceId=device-1`, "GET"),
      env,
    );
    expect((await detail.json()).plan.name).toBe("Community plan");

    const voted = await handleCommunity(
      request(`/api/community/plans/${id}/vote`, "POST", { deviceId: "device-1", value: 1 }),
      env,
    );
    expect(await voted.json()).toMatchObject({ upvotes: 1, downvotes: 0, score: 1, myVote: 1 });
    const retracted = await handleCommunity(
      request(`/api/community/plans/${id}/vote`, "POST", { deviceId: "device-1", value: 1 }),
      env,
    );
    expect(await retracted.json()).toMatchObject({ upvotes: 0, downvotes: 0, score: 0 });

    const commented = await handleCommunity(
      request(`/api/community/plans/${id}/comments`, "POST", { body: "Nice plan" }, cookie),
      env,
    );
    expect(commented.status).toBe(201);
    const comments = await handleCommunity(
      request(`/api/community/plans/${id}/comments`, "GET"),
      env,
    );
    const commentsBody = await comments.json();
    expect(commentsBody.comments).toHaveLength(1);
    const commentId = commentsBody.comments[0].id as string;
    const deleted = await handleCommunity(
      request(`/api/community/plans/${id}/comments/${commentId}`, "DELETE", undefined, cookie),
      env,
    );
    expect(deleted.status).toBe(200);

    const downloaded = await handleCommunity(
      request(`/api/community/plans/${id}/download`, "POST"),
      env,
    );
    expect(downloaded.status).toBe(200);
    expect((await downloaded.json()).name).toBe("Community plan");
  });

  it("stores and serves a plan preview", async () => {
    const { env, db } = makeEnv();
    const cookie = await seedSession(db);
    const created = await handleCommunity(
      request("/api/community/plans", "POST", upload, cookie),
      env,
    );
    const id = (await created.json()).id as string;
    const form = new FormData();
    form.set("image", new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
    const uploaded = await handleCommunity(
      new Request(`https://gtnhplanretro.tfaluc.com/api/community/plans/${id}/preview`, {
        method: "POST",
        headers: { Origin: DEFAULT_SITE_ORIGIN, Cookie: cookie, "CF-Connecting-IP": "203.0.113.9" },
        body: form,
      }),
      env,
    );
    expect(uploaded.status).toBe(200);
    const preview = await handleCommunity(
      request(`/api/community/plans/${id}/preview`, "GET"),
      env,
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await preview.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("enforces ownership and soft deletes posts", async () => {
    const { env, db } = makeEnv();
    const cookie = await seedSession(db);
    const created = await handleCommunity(
      request("/api/community/plans", "POST", upload, cookie),
      env,
    );
    const id = (await created.json()).id as string;
    expect(
      (
        await handleCommunity(
          request(`/api/community/plans/${id}`, "PUT", { name: "No session" }),
          env,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await handleCommunity(
          request(`/api/community/plans/${id}`, "PUT", { name: "Renamed" }, cookie),
          env,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await handleCommunity(
          request(`/api/community/plans/${id}`, "DELETE", undefined, cookie),
          env,
        )
      ).status,
    ).toBe(200);
    expect(db.plans.get(id)?.deleted_at).not.toBeNull();
    expect((await handleCommunity(request(`/api/community/plans/${id}`, "GET"), env)).status).toBe(
      404,
    );
  });
});
