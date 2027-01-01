import "../src/lib/zod-config";
import { normalizeBlueprintTags } from "../src/lib/blueprints/types";
import { computeCommunityPlanStats } from "../src/lib/community/plan-stats";
import {
  COMMUNITY_UPLOAD_MAX_BYTES,
  type CommunityComment,
  type CommunityPlanSummary,
} from "../src/lib/community/types";
import { entryIconSchema } from "../src/lib/model/schemas";
import type { FactoryProject, MachineTier } from "../src/lib/model/types";
import { getVoltageTierIndex } from "../src/lib/model/tiers";
import { calculateThroughput } from "../src/lib/solver";
import {
  communityCommentSchema,
  communityPatchSchema,
  communityUploadSchema,
  communityVoteSchema,
  type CommunityCommentBody,
  type CommunityPatchBody,
  type CommunityUploadBody,
  type CommunityVoteBody,
} from "../src/lib/requests/community-schema";
import { APP_VERSION } from "../src/lib/version";
import { checkOrigin, fail, getSessionUser, methodNotAllowed, type SessionUserRow } from "./auth";
import type { D1Database } from "./d1";
import { apiResponse, isJson, readCapped, type RateLimiter } from "./http";
import { parseProject, type PlanEnv } from "./plans";

export interface CommunityEnv extends PlanEnv {
  COMMUNITY_DB: D1Database;
  COMMUNITY_LIMIT_PER_IP: RateLimiter;
  COMMUNITY_LIMIT_GLOBAL: RateLimiter;
  COMMUNITY_ADMIN_TOKEN?: string;
}

interface CommunityPlanRow {
  id: string;
  name: string;
  description: string;
  game_version: string;
  dataset_version: string;
  plan_key: string;
  thumbnail_data_url: string | null;
  needs: string;
  outputs: string;
  total_eu_t: number;
  machine_count: number;
  node_count: number;
  storage_count: number;
  edge_count: number;
  highest_tier: string | null;
  highest_tier_index: number;
  upvotes: number;
  downvotes: number;
  score: number;
  downloads: number;
  views: number;
  uploader_key: string;
  author_id: string | null;
  author_name: string;
  is_public: number;
  icon: string | null;
  tags: string;
  tags_text: string;
  stats_version: string;
  comment_count: number;
  last_comment_at: number | null;
  last_activity_at: number | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface CommunityCommentRow {
  id: string;
  plan_id: string;
  author_id: string;
  author_name: string;
  body: string;
  created_at: number;
  deleted_at: number | null;
}

const MAX_PREVIEW_BYTES = 400 * 1024;
const encoder = new TextEncoder();

export function isCommunityPath(pathname: string): boolean {
  return pathname === "/api/community/plans" || pathname.startsWith("/api/community/plans/");
}

export async function handleCommunity(request: Request, env: CommunityEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/community/plans") {
    if (request.method === "GET") return listCommunityPlans(request, env);
    if (request.method === "POST") return createCommunityPlan(request, env);
    return methodNotAllowed("GET, POST");
  }

  const item = pathname.match(/^\/api\/community\/plans\/([^/]+)$/);
  if (item) {
    const id = item[1]!;
    if (request.method === "GET") return getCommunityPlanDetail(request, env, id);
    if (request.method === "PUT") return patchCommunityPlan(request, env, id);
    if (request.method === "DELETE") return deleteCommunityPlan(request, env, id);
    return methodNotAllowed("GET, PUT, DELETE");
  }

  const vote = pathname.match(/^\/api\/community\/plans\/([^/]+)\/vote$/);
  if (vote) {
    return request.method === "POST"
      ? voteCommunityPlan(request, env, vote[1]!)
      : methodNotAllowed("POST");
  }

  const download = pathname.match(/^\/api\/community\/plans\/([^/]+)\/download$/);
  if (download) {
    return request.method === "POST"
      ? downloadCommunityPlan(request, env, download[1]!)
      : methodNotAllowed("POST");
  }

  const preview = pathname.match(/^\/api\/community\/plans\/([^/]+)\/preview$/);
  if (preview) {
    if (request.method === "GET") return getCommunityPreview(request, env, preview[1]!);
    if (request.method === "POST") return putCommunityPreview(request, env, preview[1]!);
    return methodNotAllowed("GET, POST");
  }

  const comments = pathname.match(/^\/api\/community\/plans\/([^/]+)\/comments$/);
  if (comments) {
    if (request.method === "GET") return listCommunityComments(request, env, comments[1]!);
    if (request.method === "POST") return postCommunityComment(request, env, comments[1]!);
    return methodNotAllowed("GET, POST");
  }

  const comment = pathname.match(/^\/api\/community\/plans\/([^/]+)\/comments\/([^/]+)$/);
  if (comment) {
    return request.method === "DELETE"
      ? deleteCommunityComment(request, env, comment[1]!, comment[2]!)
      : methodNotAllowed("DELETE");
  }
  return fail("not-found");
}

function storageError(): Response {
  console.error("community: storage operation failed");
  return fail("unavailable");
}

function iso(value: number): string {
  return new Date(value).toISOString();
}

function nullableIso(value: number | null): string | undefined {
  return value === null ? undefined : iso(value);
}

async function checkRequest(request: Request, env: CommunityEnv): Promise<Response | null> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) return origin;
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  if (!(await env.COMMUNITY_LIMIT_PER_IP.limit({ key: ip || "no-address" })).success) {
    return fail("rate-limited");
  }
  if (!(await env.COMMUNITY_LIMIT_GLOBAL.limit({ key: "site" })).success) {
    return fail("rate-limited");
  }
  return null;
}

async function optionalUser(request: Request, env: CommunityEnv): Promise<SessionUserRow | null> {
  try {
    return await getSessionUser(request, env);
  } catch {
    return null;
  }
}

async function requireUser(
  request: Request,
  env: CommunityEnv,
): Promise<{ user: SessionUserRow } | Response> {
  try {
    const user = await getSessionUser(request, env);
    return user ? { user } : fail("unauthorized");
  } catch {
    return storageError();
  }
}

async function readJson(request: Request, maxBytes: number): Promise<unknown | Response> {
  if (!isJson(request.headers.get("Content-Type"))) return fail("unsupported-media-type");
  const bytes = await readCapped(request, maxBytes);
  if (bytes === "too-large") return fail("too-large");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("bad-json");
  }
}

async function parseUpload(request: Request): Promise<{ data: CommunityUploadBody } | Response> {
  const raw = await readJson(request, COMMUNITY_UPLOAD_MAX_BYTES);
  if (raw instanceof Response) return raw;
  const parsed = communityUploadSchema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail("invalid");
}

async function parsePatch(request: Request): Promise<{ data: CommunityPatchBody } | Response> {
  const raw = await readJson(request, COMMUNITY_UPLOAD_MAX_BYTES);
  if (raw instanceof Response) return raw;
  const parsed = communityPatchSchema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail("invalid");
}

async function parseVote(request: Request): Promise<{ data: CommunityVoteBody } | Response> {
  const raw = await readJson(request, 4096);
  if (raw instanceof Response) return raw;
  const parsed = communityVoteSchema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail("invalid");
}

async function parseComment(request: Request): Promise<{ data: CommunityCommentBody } | Response> {
  const raw = await readJson(request, 4096);
  if (raw instanceof Response) return raw;
  const parsed = communityCommentSchema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail("invalid");
}

async function actorKey(request: Request, deviceId: string): Promise<string> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${deviceId}|${ip}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function jsonValue<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function iconValue(value: string | null) {
  if (!value) return undefined;
  try {
    const parsed = entryIconSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function planRow(env: CommunityEnv, id: string): Promise<CommunityPlanRow | null> {
  return env.COMMUNITY_DB.prepare("SELECT * FROM community_plans WHERE id = ?")
    .bind(id)
    .first<CommunityPlanRow>();
}

function isAdmin(request: Request, env: CommunityEnv): boolean {
  const token = env.COMMUNITY_ADMIN_TOKEN;
  return Boolean(token && request.headers.get("x-admin-token") === token);
}

function canManage(
  request: Request,
  env: CommunityEnv,
  row: CommunityPlanRow,
  user: SessionUserRow | null,
): boolean {
  return isAdmin(request, env) || Boolean(user && row.author_id === user.id);
}

function visible(row: CommunityPlanRow, user: SessionUserRow | null): boolean {
  return row.deleted_at === null && (Boolean(row.is_public) || row.author_id === user?.id);
}

function summary(
  row: CommunityPlanRow,
  user: SessionUserRow | null,
  myVotes: Map<string, 1 | -1>,
): CommunityPlanSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    gameVersion: row.game_version,
    datasetVersionId: row.dataset_version,
    tags: jsonValue<string[]>(row.tags, []),
    isPublic: Boolean(row.is_public),
    icon: iconValue(row.icon),
    upvotes: row.upvotes,
    downvotes: row.downvotes,
    score: row.upvotes - row.downvotes,
    downloads: row.downloads,
    views: row.views,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    commentCount: row.comment_count,
    lastCommentAt: nullableIso(row.last_comment_at),
    lastActivityAt: nullableIso(row.last_activity_at) ?? iso(row.updated_at),
    authorName: row.author_name || undefined,
    isMine: row.author_id === user?.id,
    myVote: myVotes.get(row.id),
    nodeCount: row.node_count,
    storageCount: row.storage_count,
    edgeCount: row.edge_count,
    machineCount: row.machine_count,
    totalEuT: row.total_eu_t,
    highestTier: row.highest_tier as CommunityPlanSummary["highestTier"],
    highestTierIndex: row.highest_tier_index,
    needs: jsonValue<CommunityPlanSummary["needs"]>(row.needs, []),
    outputs: jsonValue<CommunityPlanSummary["outputs"]>(row.outputs, []),
  };
}

async function readProject(
  env: CommunityEnv,
  row: CommunityPlanRow,
): Promise<FactoryProject | null> {
  const object = await env.PLANS.get(row.plan_key);
  if (!object) return null;
  try {
    return parseProject(JSON.parse(await object.text()));
  } catch {
    return null;
  }
}

function deriveStats(project: FactoryProject) {
  return computeCommunityPlanStats(project, calculateThroughput(project));
}

async function recordEvent(env: CommunityEnv, key: string, action: string): Promise<void> {
  await env.COMMUNITY_DB.prepare(
    "INSERT INTO community_events (actor_key, action, created_at) VALUES (?, ?, ?)",
  )
    .bind(key, action, Date.now())
    .run()
    .catch(() => undefined);
}

async function listCommunityPlans(request: Request, env: CommunityEnv): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const user = await optionalUser(request, env);
  const params = new URL(request.url).searchParams;
  const mine = params.get("mine") === "1";
  if (mine && !user) return fail("unauthorized");
  const deviceId = params.get("deviceId") ?? "";
  const key = deviceId ? await actorKey(request, deviceId) : undefined;
  try {
    const query = env.COMMUNITY_DB.prepare(
      `SELECT * FROM community_plans WHERE deleted_at IS NULL ${mine ? "AND author_id = ?" : "AND is_public = 1"} ORDER BY created_at DESC LIMIT 1000`,
    );
    const result = await (mine ? query.bind(user!.id) : query).all<CommunityPlanRow>();
    const votes = key
      ? await env.COMMUNITY_DB.prepare(
          "SELECT plan_id, value FROM community_votes WHERE voter_key = ?",
        )
          .bind(key)
          .all<{ plan_id: string; value: 1 | -1 }>()
      : { results: [] as { plan_id: string; value: 1 | -1 }[] };
    const myVotes = new Map(votes.results.map((vote) => [vote.plan_id, vote.value]));
    let plans = result.results.map((row) => summary(row, user, myVotes));

    const search = (params.get("search") ?? "").trim().toLowerCase();
    if (search) {
      plans = plans.filter((plan) =>
        `${plan.name} ${plan.description} ${plan.tags.join(" ")}`.toLowerCase().includes(search),
      );
    }
    const maxTier = params.get("maxTier");
    if (maxTier) {
      const index = getVoltageTierIndex(maxTier as Exclude<MachineTier, "DEMO">);
      if (index >= 0) plans = plans.filter((plan) => plan.highestTierIndex <= index);
    }
    const gameVersion = params.get("gameVersion");
    if (gameVersion) plans = plans.filter((plan) => plan.gameVersion === gameVersion);
    const maxEuT = Number(params.get("maxEuT"));
    if (Number.isFinite(maxEuT) && params.has("maxEuT")) {
      plans = plans.filter((plan) => plan.totalEuT <= maxEuT);
    }
    const makes = (params.get("makes") ?? "").split(",").filter(Boolean);
    const takes = (params.get("takes") ?? "").split(",").filter(Boolean);
    const hasResources = (
      plan: CommunityPlanSummary,
      resources: CommunityPlanSummary["needs"],
      keys: string[],
    ) =>
      keys.every((key) =>
        resources.some((resource) => `${resource.kind}:${resource.resourceId}` === key),
      );
    if (makes.length) plans = plans.filter((plan) => hasResources(plan, plan.needs, makes));
    if (takes.length) plans = plans.filter((plan) => hasResources(plan, plan.outputs, takes));

    const sort = params.get("sort") ?? "new";
    const by = (left: number, right: number) => right - left;
    const comparators: Record<
      string,
      (a: CommunityPlanSummary, b: CommunityPlanSummary) => number
    > = {
      new: (a, b) => by(Date.parse(a.createdAt), Date.parse(b.createdAt)),
      top: (a, b) => by(a.score, b.score) || by(Date.parse(a.createdAt), Date.parse(b.createdAt)),
      downloads: (a, b) => by(a.downloads, b.downloads),
      views: (a, b) => by(a.views, b.views),
      machines: (a, b) => by(a.machineCount, b.machineCount),
      nodes: (a, b) => by(a.nodeCount, b.nodeCount),
      power: (a, b) => by(a.totalEuT, b.totalEuT),
      lowPower: (a, b) => by(b.totalEuT, a.totalEuT),
      tier: (a, b) => by(a.highestTierIndex, b.highestTierIndex),
      comments: (a, b) => by(a.commentCount, b.commentCount),
      commented: (a, b) =>
        by(
          a.lastCommentAt ? Date.parse(a.lastCommentAt) : 0,
          b.lastCommentAt ? Date.parse(b.lastCommentAt) : 0,
        ),
      active: (a, b) =>
        by(
          a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0,
          b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0,
        ),
    };
    plans.sort(comparators[sort] ?? comparators.new);

    const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
    const pageSize = Math.min(
      96,
      Math.max(1, Number.parseInt(params.get("pageSize") ?? "48", 10) || 48),
    );
    const total = plans.length;
    const versions = await env.COMMUNITY_DB.prepare(
      "SELECT DISTINCT game_version FROM community_plans WHERE is_public = 1 AND deleted_at IS NULL AND game_version <> '' ORDER BY game_version DESC",
    ).all<{ game_version: string }>();
    return apiResponse({
      plans: plans.slice((page - 1) * pageSize, page * pageSize),
      total,
      page,
      pageSize,
      gameVersions: versions.results.map((row) => row.game_version),
    });
  } catch {
    return storageError();
  }
}

async function createCommunityPlan(request: Request, env: CommunityEnv): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  const parsed = await parseUpload(request);
  if (parsed instanceof Response) return parsed;
  const body = parsed.data;
  const project = parseProject(body.plan);
  if (!project || project.nodes.length === 0) return fail("invalid");
  let stats: ReturnType<typeof deriveStats>;
  try {
    stats = deriveStats(project);
  } catch {
    return fail("invalid");
  }
  const id = crypto.randomUUID();
  const key = `community/${id}/plan.json`;
  const now = Date.now();
  const tags = normalizeBlueprintTags(body.tags);
  try {
    await env.PLANS.put(key, JSON.stringify(project), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch {
    return storageError();
  }
  try {
    await env.COMMUNITY_DB.prepare(
      `INSERT INTO community_plans
        (id, name, description, game_version, dataset_version, plan_key, needs, outputs,
         total_eu_t, machine_count, node_count, storage_count, edge_count, highest_tier,
         highest_tier_index, uploader_key, author_id, author_name, is_public, icon, tags,
         tags_text, stats_version, last_activity_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        body.name,
        body.description,
        body.gameVersion,
        body.datasetVersionId,
        key,
        JSON.stringify(stats.needs),
        JSON.stringify(stats.outputs),
        stats.totalEuT,
        stats.machineCount,
        stats.nodeCount,
        stats.storageCount,
        stats.edgeCount,
        stats.highestTier ?? null,
        stats.highestTierIndex,
        await actorKey(request, body.deviceId),
        auth.user.id,
        auth.user.username,
        body.icon ? JSON.stringify(body.icon) : null,
        JSON.stringify(tags),
        tags.join(" "),
        APP_VERSION,
        now,
        now,
        now,
      )
      .run();
  } catch {
    await env.PLANS.delete(key).catch(() => undefined);
    return storageError();
  }
  await recordEvent(env, await actorKey(request, body.deviceId), "upload");
  return apiResponse({ id }, 201);
}

async function getCommunityPlanDetail(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const user = await optionalUser(request, env);
  try {
    const row = await planRow(env, id);
    if (!row || !visible(row, user)) return fail("not-found");
    if (new URL(request.url).searchParams.get("countView") !== "0") {
      await env.COMMUNITY_DB.prepare("UPDATE community_plans SET views = views + 1 WHERE id = ?")
        .bind(id)
        .run();
      row.views += 1;
    }
    const key = new URL(request.url).searchParams.get("deviceId");
    const votes = key
      ? await env.COMMUNITY_DB.prepare(
          "SELECT plan_id, value FROM community_votes WHERE voter_key = ? AND plan_id = ?",
        )
          .bind(await actorKey(request, key), id)
          .all<{ plan_id: string; value: 1 | -1 }>()
      : { results: [] as { plan_id: string; value: 1 | -1 }[] };
    return apiResponse({
      plan: summary(row, user, new Map(votes.results.map((vote) => [vote.plan_id, vote.value]))),
    });
  } catch {
    return storageError();
  }
}

async function downloadCommunityPlan(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const user = await optionalUser(request, env);
  try {
    const row = await planRow(env, id);
    if (!row || !visible(row, user)) return fail("not-found");
    const project = await readProject(env, row);
    if (!project) return fail("not-found");
    await env.COMMUNITY_DB.prepare(
      "UPDATE community_plans SET downloads = downloads + 1 WHERE id = ?",
    )
      .bind(id)
      .run();
    return apiResponse({ name: row.name, plan: project });
  } catch {
    return storageError();
  }
}

async function patchCommunityPlan(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  const parsed = await parsePatch(request);
  if (parsed instanceof Response) return parsed;
  try {
    const row = await planRow(env, id);
    if (!row || row.deleted_at !== null) return fail("not-found");
    if (!canManage(request, env, row, auth.user)) return fail("forbidden");
    const body = parsed.data;
    const assignments: string[] = [];
    const values: unknown[] = [];
    if (body.name !== undefined) {
      assignments.push("name = ?");
      values.push(body.name);
    }
    if (body.description !== undefined) {
      assignments.push("description = ?");
      values.push(body.description);
    }
    if (body.tags !== undefined) {
      const tags = normalizeBlueprintTags(body.tags);
      assignments.push("tags = ?", "tags_text = ?");
      values.push(JSON.stringify(tags), tags.join(" "));
    }
    if (body.isPublic !== undefined) {
      assignments.push("is_public = ?");
      values.push(body.isPublic ? 1 : 0);
    }
    if (body.icon !== undefined) {
      assignments.push("icon = ?");
      values.push(body.icon ? JSON.stringify(body.icon) : null);
    }
    if (body.plan !== undefined) {
      const project = parseProject(body.plan);
      if (!project || project.nodes.length === 0) return fail("invalid");
      let stats: ReturnType<typeof deriveStats>;
      try {
        stats = deriveStats(project);
      } catch {
        return fail("invalid");
      }
      await env.PLANS.put(row.plan_key, JSON.stringify(project), {
        httpMetadata: { contentType: "application/json" },
      });
      assignments.push(
        "needs = ?",
        "outputs = ?",
        "total_eu_t = ?",
        "machine_count = ?",
        "node_count = ?",
        "storage_count = ?",
        "edge_count = ?",
        "highest_tier = ?",
        "highest_tier_index = ?",
        "stats_version = ?",
      );
      values.push(
        JSON.stringify(stats.needs),
        JSON.stringify(stats.outputs),
        stats.totalEuT,
        stats.machineCount,
        stats.nodeCount,
        stats.storageCount,
        stats.edgeCount,
        stats.highestTier ?? null,
        stats.highestTierIndex,
        APP_VERSION,
      );
    }
    const now = Date.now();
    assignments.push("updated_at = ?", "last_activity_at = ?");
    values.push(now, now, id);
    await env.COMMUNITY_DB.prepare(
      `UPDATE community_plans SET ${assignments.join(", ")} WHERE id = ?`,
    )
      .bind(...values)
      .run();
    return apiResponse({ id });
  } catch {
    return storageError();
  }
}

async function deleteCommunityPlan(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  try {
    const row = await planRow(env, id);
    if (!row || row.deleted_at !== null) return fail("not-found");
    if (!canManage(request, env, row, auth.user)) return fail("forbidden");
    await env.COMMUNITY_DB.prepare(
      "UPDATE community_plans SET deleted_at = ?, is_public = 0 WHERE id = ?",
    )
      .bind(Date.now(), id)
      .run();
    return apiResponse({ ok: true });
  } catch {
    return storageError();
  }
}

async function voteCommunityPlan(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const parsed = await parseVote(request);
  if (parsed instanceof Response) return parsed;
  const user = await optionalUser(request, env);
  try {
    const row = await planRow(env, id);
    if (!row || !visible(row, user)) return fail("not-found");
    const key = await actorKey(request, parsed.data.deviceId);
    const existing = await env.COMMUNITY_DB.prepare(
      "SELECT value FROM community_votes WHERE plan_id = ? AND voter_key = ?",
    )
      .bind(id, key)
      .first<{ value: 1 | -1 }>();
    if (existing?.value === parsed.data.value) {
      await env.COMMUNITY_DB.prepare(
        "DELETE FROM community_votes WHERE plan_id = ? AND voter_key = ?",
      )
        .bind(id, key)
        .run();
    } else {
      await env.COMMUNITY_DB.prepare(
        `INSERT INTO community_votes (plan_id, voter_key, value, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(plan_id, voter_key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`,
      )
        .bind(id, key, parsed.data.value, Date.now())
        .run();
    }
    const counts = await env.COMMUNITY_DB.prepare(
      `SELECT COALESCE(SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END), 0) AS upvotes,
              COALESCE(SUM(CASE WHEN value = -1 THEN 1 ELSE 0 END), 0) AS downvotes
       FROM community_votes WHERE plan_id = ?`,
    )
      .bind(id)
      .first<{ upvotes: number; downvotes: number }>();
    const upvotes = counts?.upvotes ?? 0;
    const downvotes = counts?.downvotes ?? 0;
    await env.COMMUNITY_DB.prepare(
      "UPDATE community_plans SET upvotes = ?, downvotes = ? WHERE id = ?",
    )
      .bind(upvotes, downvotes, id)
      .run();
    await recordEvent(env, key, "vote");
    return apiResponse({
      upvotes,
      downvotes,
      score: upvotes - downvotes,
      myVote: existing?.value === parsed.data.value ? undefined : parsed.data.value,
    });
  } catch {
    return storageError();
  }
}

async function listCommunityComments(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const user = await optionalUser(request, env);
  try {
    const row = await planRow(env, id);
    if (!row || !visible(row, user)) return fail("not-found");
    const result = await env.COMMUNITY_DB.prepare(
      "SELECT * FROM community_comments WHERE plan_id = ? AND deleted_at IS NULL ORDER BY created_at",
    )
      .bind(id)
      .all<CommunityCommentRow>();
    const comments: CommunityComment[] = result.results.map((comment) => ({
      id: comment.id,
      planId: comment.plan_id,
      authorName: comment.author_name,
      body: comment.body,
      createdAt: iso(comment.created_at),
      isMine: comment.author_id === user?.id,
      canDelete: Boolean(
        isAdmin(request, env) ||
        (user && (comment.author_id === user.id || row.author_id === user.id)),
      ),
    }));
    return apiResponse({ comments });
  } catch {
    return storageError();
  }
}

async function postCommunityComment(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  const parsed = await parseComment(request);
  if (parsed instanceof Response) return parsed;
  try {
    const row = await planRow(env, id);
    if (!row || !visible(row, auth.user)) return fail("not-found");
    const commentId = crypto.randomUUID();
    const now = Date.now();
    await env.COMMUNITY_DB.prepare(
      "INSERT INTO community_comments (id, plan_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(commentId, id, auth.user.id, auth.user.username, parsed.data.body, now)
      .run();
    await env.COMMUNITY_DB.prepare(
      `UPDATE community_plans SET comment_count = comment_count + 1, last_comment_at = ?,
       last_activity_at = ? WHERE id = ?`,
    )
      .bind(now, now, id)
      .run();
    await recordEvent(env, auth.user.id, "comment");
    return apiResponse(
      {
        comment: {
          id: commentId,
          planId: id,
          authorName: auth.user.username,
          body: parsed.data.body,
          createdAt: iso(now),
          isMine: true,
          canDelete: true,
        },
      },
      201,
    );
  } catch {
    return storageError();
  }
}

async function deleteCommunityComment(
  request: Request,
  env: CommunityEnv,
  id: string,
  commentId: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const user = await optionalUser(request, env);
  try {
    const [row, comment] = await Promise.all([
      planRow(env, id),
      env.COMMUNITY_DB.prepare("SELECT * FROM community_comments WHERE id = ? AND plan_id = ?")
        .bind(commentId, id)
        .first<CommunityCommentRow>(),
    ]);
    if (!row || !comment || row.deleted_at !== null || comment.deleted_at !== null)
      return fail("not-found");
    const allowed =
      isAdmin(request, env) ||
      Boolean(user && (comment.author_id === user.id || row.author_id === user.id));
    if (!allowed) return fail("forbidden");
    const now = Date.now();
    await env.COMMUNITY_DB.prepare("UPDATE community_comments SET deleted_at = ? WHERE id = ?")
      .bind(now, commentId)
      .run();
    const counts = await env.COMMUNITY_DB.prepare(
      "SELECT COUNT(*) AS count, MAX(created_at) AS latest FROM community_comments WHERE plan_id = ? AND deleted_at IS NULL",
    )
      .bind(id)
      .first<{ count: number; latest: number | null }>();
    await env.COMMUNITY_DB.prepare(
      `UPDATE community_plans SET comment_count = ?, last_comment_at = ?, last_activity_at = ? WHERE id = ?`,
    )
      .bind(counts?.count ?? 0, counts?.latest ?? null, now, id)
      .run();
    return apiResponse({ ok: true });
  } catch {
    return storageError();
  }
}

async function getCommunityPreview(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const user = await optionalUser(request, env);
  try {
    const row = await planRow(env, id);
    if (!row || !visible(row, user) || !row.thumbnail_data_url) return fail("not-found");
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(
      row.thumbnail_data_url,
    );
    if (!match) return fail("not-found");
    const binary = atob(match[2]!);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new Response(bytes, {
      headers: {
        "Content-Type": match[1]!,
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return storageError();
  }
}

async function putCommunityPreview(
  request: Request,
  env: CommunityEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  try {
    const row = await planRow(env, id);
    if (!row || row.deleted_at !== null) return fail("not-found");
    if (!canManage(request, env, row, auth.user)) return fail("forbidden");
    const declared = Number(request.headers.get("Content-Length") ?? 0);
    if (declared > MAX_PREVIEW_BYTES + 1024) return fail("too-large");
    const form = await request.formData();
    const image = form.get("image");
    if (!(image instanceof Blob) || image.size > MAX_PREVIEW_BYTES) return fail("too-large");
    if (!["image/jpeg", "image/png", "image/webp"].includes(image.type)) return fail("invalid");
    const bytes = new Uint8Array(await image.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    const dataUrl = `data:${image.type};base64,${btoa(binary)}`;
    await env.COMMUNITY_DB.prepare("UPDATE community_plans SET thumbnail_data_url = ? WHERE id = ?")
      .bind(dataUrl, id)
      .run();
    return apiResponse({ ok: true });
  } catch {
    return storageError();
  }
}
