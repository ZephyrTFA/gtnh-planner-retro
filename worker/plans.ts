import "../src/lib/zod-config";
import { MAX_PLAN_JSON_BYTES } from "../src/lib/import-export/bounded-inflate";
import { normalizeProjectFuelProfiles } from "../src/lib/model/fuels";
import { factoryProjectSchema } from "../src/lib/model/schemas";
import type { FactoryProject } from "../src/lib/model/types";
import {
  PLAN_NAME_MAX,
  PLAN_SHORT_ID_LENGTH,
  planWriteSchema,
  type HostedPlanMeta,
  type HostedPlanRevisionMeta,
  type PlanWriteBody,
} from "../src/lib/requests/plan-schema";
import { checkOrigin, fail, getSessionUser, methodNotAllowed, type SessionUserRow } from "./auth";
import type { D1Database } from "./d1";
import { apiResponse, isJson, readCapped, type RateLimiter } from "./http";
import type { R2Bucket } from "./r2";

export interface PlanEnv {
  DB: D1Database;
  PLANS: R2Bucket;
  PLAN_LIMIT_PER_IP: RateLimiter;
  PLAN_LIMIT_GLOBAL: RateLimiter;
  SITE_ORIGIN?: string;
  LOCAL_DEV?: string;
}

const MAX_PLAN_BODY_BYTES = MAX_PLAN_JSON_BYTES + 4096;
const SHORT_ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const PLAN_ID = /^[A-Za-z0-9-]{1,100}$/;

export interface PlanRow {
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

export function isPlanPath(pathname: string): boolean {
  return pathname === "/api/plans" || pathname.startsWith("/api/plans/");
}

export async function handlePlans(request: Request, env: PlanEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/plans") {
    if (request.method === "GET") {
      return listPlans(request, env);
    }
    if (request.method === "POST") {
      return createPlan(request, env);
    }
    return methodNotAllowed("GET, POST");
  }

  const shared = pathname.match(/^\/api\/plans\/shared\/([A-Za-z0-9]{12})$/);
  if (shared) {
    if (request.method !== "GET") {
      return methodNotAllowed("GET");
    }
    return getSharedPlan(request, env, shared[1]!);
  }

  const revisions = pathname.match(/^\/api\/plans\/([^/]+)\/revisions$/);
  if (revisions && PLAN_ID.test(revisions[1]!)) {
    if (request.method !== "GET") {
      return methodNotAllowed("GET");
    }
    return listPlanRevisions(request, env, revisions[1]!);
  }

  const revision = pathname.match(/^\/api\/plans\/([^/]+)\/revisions\/([1-9]\d{0,6})$/);
  if (revision && PLAN_ID.test(revision[1]!)) {
    if (request.method !== "GET") {
      return methodNotAllowed("GET");
    }
    return getPlanRevision(request, env, revision[1]!, Number(revision[2]));
  }

  const item = pathname.match(/^\/api\/plans\/([^/]+)$/);
  if (item && PLAN_ID.test(item[1]!)) {
    const id = item[1]!;
    if (request.method === "GET") {
      return getOwnedPlan(request, env, id);
    }
    if (request.method === "PUT") {
      return updatePlan(request, env, id);
    }
    if (request.method === "DELETE") {
      return deletePlan(request, env, id);
    }
    return methodNotAllowed("GET, PUT, DELETE");
  }
  return fail("not-found");
}

function storageError(): Response {
  console.error("plans: storage operation failed");
  return fail("unavailable");
}

async function checkLimits(request: Request, env: PlanEnv): Promise<Response | null> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  if (!(await env.PLAN_LIMIT_PER_IP.limit({ key: ip || "no-address" })).success) {
    return fail("rate-limited");
  }
  if (!(await env.PLAN_LIMIT_GLOBAL.limit({ key: "site" })).success) {
    return fail("rate-limited");
  }
  return null;
}

async function requireUser(
  request: Request,
  env: PlanEnv,
): Promise<{ user: SessionUserRow } | Response> {
  try {
    const user = await getSessionUser(request, env);
    return user ? { user } : fail("unauthorized");
  } catch {
    return storageError();
  }
}

async function parseWrite(
  request: Request,
): Promise<{ data: PlanWriteBody; project: FactoryProject } | Response> {
  if (!isJson(request.headers.get("Content-Type"))) {
    return fail("unsupported-media-type");
  }
  const bytes = await readCapped(request, MAX_PLAN_BODY_BYTES);
  if (bytes === "too-large") {
    return fail("too-large");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("bad-json");
  }
  const parsed = planWriteSchema.safeParse(raw);
  if (!parsed.success || parsed.data.plan === undefined) {
    return fail("invalid");
  }
  const project = parseProject(parsed.data.plan);
  return project ? { data: parsed.data, project } : fail("invalid");
}

export function parseProject(value: unknown): FactoryProject | null {
  try {
    return normalizeProjectFuelProfiles(factoryProjectSchema.parse(value));
  } catch {
    return null;
  }
}

function nameFor(
  project: FactoryProject,
  requested: string | undefined,
  fallback?: string,
): string | null {
  const name = (requested ?? fallback ?? project.name).trim();
  return name.length > 0 && name.length <= PLAN_NAME_MAX ? name : null;
}

function namedProject(project: FactoryProject, name: string): FactoryProject {
  return { ...project, name };
}

function randomShortId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PLAN_SHORT_ID_LENGTH));
  return Array.from(bytes, (byte) => SHORT_ID_ALPHABET[byte % SHORT_ID_ALPHABET.length]!).join("");
}

function iso(value: number): string {
  return new Date(value).toISOString();
}

function meta(row: PlanRow): HostedPlanMeta {
  return {
    id: row.id,
    shortId: row.short_id,
    name: row.name,
    revision: row.current_revision,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function readProject(env: PlanEnv, row: PlanRow): Promise<FactoryProject | null> {
  return readRevisionProject(env, row.id, row.current_revision);
}

async function readRevisionProject(
  env: PlanEnv,
  planId: string,
  revision: number,
): Promise<FactoryProject | null> {
  const revisionRow = await env.DB.prepare(
    "SELECT object_key FROM plan_revisions WHERE plan_id = ? AND revision = ?",
  )
    .bind(planId, revision)
    .first<{ object_key: string }>();
  if (!revisionRow) {
    return null;
  }
  const object = await env.PLANS.get(revisionRow.object_key);
  if (!object) {
    return null;
  }
  try {
    return parseProject(JSON.parse(await object.text()));
  } catch {
    return null;
  }
}

async function listPlans(request: Request, env: PlanEnv): Promise<Response> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  const limitFailure = await checkLimits(request, env);
  if (limitFailure) {
    return limitFailure;
  }
  const auth = await requireUser(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const result = await env.DB.prepare(
      "SELECT id, owner_id, short_id, name, current_revision, created_at, updated_at, deleted_at FROM plans WHERE owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 500",
    )
      .bind(auth.user.id)
      .all<PlanRow>();
    return apiResponse({ ok: true, plans: result.results.map(meta) });
  } catch {
    return storageError();
  }
}

async function getOwnedPlan(request: Request, env: PlanEnv, id: string): Promise<Response> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  const limitFailure = await checkLimits(request, env);
  if (limitFailure) {
    return limitFailure;
  }
  const auth = await requireUser(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const row = await env.DB.prepare(
      "SELECT id, owner_id, short_id, name, current_revision, created_at, updated_at, deleted_at FROM plans WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
    )
      .bind(id, auth.user.id)
      .first<PlanRow>();
    if (!row) {
      return fail("not-found");
    }
    const project = await readProject(env, row);
    return project ? apiResponse({ ok: true, plan: meta(row), project }) : fail("not-found");
  } catch {
    return storageError();
  }
}

async function getSharedPlan(request: Request, env: PlanEnv, shortId: string): Promise<Response> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  const limitFailure = await checkLimits(request, env);
  if (limitFailure) {
    return limitFailure;
  }
  try {
    const row = await env.DB.prepare(
      "SELECT id, owner_id, short_id, name, current_revision, created_at, updated_at, deleted_at FROM plans WHERE short_id = ? AND deleted_at IS NULL",
    )
      .bind(shortId)
      .first<PlanRow>();
    if (!row) {
      return fail("not-found");
    }
    const project = await readProject(env, row);
    return project ? apiResponse({ ok: true, plan: meta(row), project }) : fail("not-found");
  } catch {
    return storageError();
  }
}

async function revisionPlanRow(
  request: Request,
  env: PlanEnv,
  id: string,
): Promise<{ row: PlanRow } | Response> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  const limitFailure = await checkLimits(request, env);
  if (limitFailure) {
    return limitFailure;
  }
  const auth = await requireUser(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const row = await env.DB.prepare(
      "SELECT id, owner_id, short_id, name, current_revision, created_at, updated_at, deleted_at FROM plans WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
    )
      .bind(id, auth.user.id)
      .first<PlanRow>();
    return row ? { row } : fail("not-found");
  } catch {
    return storageError();
  }
}

async function listPlanRevisions(request: Request, env: PlanEnv, id: string): Promise<Response> {
  const access = await revisionPlanRow(request, env, id);
  if (access instanceof Response) {
    return access;
  }
  try {
    const result = await env.DB.prepare(
      "SELECT plan_id, revision, object_key, created_at FROM plan_revisions WHERE plan_id = ? ORDER BY revision DESC LIMIT 500",
    )
      .bind(access.row.id)
      .all<RevisionRow>();
    const revisions: HostedPlanRevisionMeta[] = result.results.map((row) => ({
      revision: row.revision,
      createdAt: iso(row.created_at),
    }));
    return apiResponse({ ok: true, revisions });
  } catch {
    return storageError();
  }
}

async function getPlanRevision(
  request: Request,
  env: PlanEnv,
  id: string,
  revision: number,
): Promise<Response> {
  const access = await revisionPlanRow(request, env, id);
  if (access instanceof Response) {
    return access;
  }
  try {
    const revisionRow = await env.DB.prepare(
      "SELECT plan_id, revision, object_key, created_at FROM plan_revisions WHERE plan_id = ? AND revision = ?",
    )
      .bind(access.row.id, revision)
      .first<RevisionRow>();
    if (!revisionRow) {
      return fail("not-found");
    }
    const project = await readRevisionProject(env, access.row.id, revision);
    return project
      ? apiResponse({
          ok: true,
          revision: { revision: revisionRow.revision, createdAt: iso(revisionRow.created_at) },
          project,
        })
      : fail("not-found");
  } catch {
    return storageError();
  }
}

async function createPlan(request: Request, env: PlanEnv): Promise<Response> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  const parsed = await parseWrite(request);
  if (parsed instanceof Response) {
    return parsed;
  }
  const limitFailure = await checkLimits(request, env);
  if (limitFailure) {
    return limitFailure;
  }
  const auth = await requireUser(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  const name = nameFor(parsed.project, parsed.data.name);
  if (!name) {
    return fail("invalid");
  }
  const project = namedProject(parsed.project, name);

  for (let attempt = 0; attempt < 5; attempt++) {
    const id = parsed.data.id ?? crypto.randomUUID();
    const shortId = randomShortId();
    let existing: unknown;
    try {
      existing = await env.DB.prepare("SELECT 1 FROM plans WHERE short_id = ?")
        .bind(shortId)
        .first();
    } catch {
      return storageError();
    }
    if (existing) {
      continue;
    }
    const now = Date.now();
    const key = `plans/${id}/1`;
    try {
      await env.PLANS.put(key, JSON.stringify(project), {
        httpMetadata: { contentType: "application/json" },
      });
    } catch {
      return storageError();
    }
    try {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO plans (id, owner_id, short_id, name, current_revision, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(id, auth.user.id, shortId, name, 1, now, now, null),
        env.DB.prepare(
          "INSERT INTO plan_revisions (plan_id, revision, object_key, created_at) VALUES (?, ?, ?, ?)",
        ).bind(id, 1, key, now),
      ]);
    } catch (error) {
      await env.PLANS.delete(key).catch(() => undefined);
      if (/UNIQUE constraint failed: plans\.short_id/i.test(String(error))) {
        continue;
      }
      if (/UNIQUE constraint failed: plans\.id/i.test(String(error))) {
        return fail("conflict");
      }
      return storageError();
    }
    const row: PlanRow = {
      id,
      owner_id: auth.user.id,
      short_id: shortId,
      name,
      current_revision: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    return apiResponse({ ok: true, plan: meta(row) }, 201);
  }
  return fail("conflict");
}

async function updatePlan(request: Request, env: PlanEnv, id: string): Promise<Response> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  const parsed = await parseWrite(request);
  if (parsed instanceof Response) {
    return parsed;
  }
  const limitFailure = await checkLimits(request, env);
  if (limitFailure) {
    return limitFailure;
  }
  const auth = await requireUser(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  let row: PlanRow | null;
  try {
    row = await env.DB.prepare(
      "SELECT id, owner_id, short_id, name, current_revision, created_at, updated_at, deleted_at FROM plans WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
    )
      .bind(id, auth.user.id)
      .first<PlanRow>();
  } catch {
    return storageError();
  }
  if (!row) {
    return fail("not-found");
  }
  const name = nameFor(parsed.project, parsed.data.name, row.name);
  if (!name) {
    return fail("invalid");
  }
  const project = namedProject(parsed.project, name);
  const revision = row.current_revision + 1;
  const now = Date.now();
  const key = `plans/${id}/${revision}`;
  try {
    await env.PLANS.put(key, JSON.stringify(project), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch {
    return storageError();
  }
  try {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE plans SET name = ?, current_revision = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
      ).bind(name, revision, now, id, auth.user.id),
      env.DB.prepare(
        "INSERT INTO plan_revisions (plan_id, revision, object_key, created_at) VALUES (?, ?, ?, ?)",
      ).bind(id, revision, key, now),
    ]);
  } catch (error) {
    await env.PLANS.delete(key).catch(() => undefined);
    if (/UNIQUE constraint failed: plan_revisions/i.test(String(error))) {
      return fail("conflict");
    }
    return storageError();
  }
  return apiResponse({
    ok: true,
    plan: meta({ ...row, name, current_revision: revision, updated_at: now }),
  });
}

async function deletePlan(request: Request, env: PlanEnv, id: string): Promise<Response> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  const limitFailure = await checkLimits(request, env);
  if (limitFailure) {
    return limitFailure;
  }
  const auth = await requireUser(request, env);
  if (auth instanceof Response) {
    return auth;
  }
  try {
    const row = await env.DB.prepare(
      "SELECT id FROM plans WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
    )
      .bind(id, auth.user.id)
      .first<{ id: string }>();
    if (!row) {
      return fail("not-found");
    }
    await env.DB.prepare("UPDATE plans SET deleted_at = ? WHERE id = ? AND owner_id = ?")
      .bind(Date.now(), id, auth.user.id)
      .run();
    return apiResponse({ ok: true });
  } catch {
    return storageError();
  }
}
