import "../src/lib/zod-config";
import { MAX_PLAN_JSON_BYTES } from "../src/lib/import-export/bounded-inflate";
import { entryIconSchema } from "../src/lib/model/schemas";
import type { EntryIcon } from "../src/lib/model/types";
import type { RemoteDesignMeta, RemoteFolder } from "../src/lib/library/sync-types";
import {
  libraryDesignUpsertSchema,
  libraryFolderUpsertSchema,
  type LibraryDesignUpsert,
  type LibraryFolderUpsert,
} from "../src/lib/requests/library-schema";
import { checkOrigin, fail, getSessionUser, methodNotAllowed, type SessionUserRow } from "./auth";
import type { D1Database } from "./d1";
import { apiResponse, isJson, readCapped, type RateLimiter } from "./http";
import { handlePlans, parseProject, readProject, type PlanEnv, type PlanRow } from "./plans";

export interface LibraryEnv extends PlanEnv {
  LIBRARY_LIMIT_PER_IP: RateLimiter;
  LIBRARY_LIMIT_GLOBAL: RateLimiter;
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_LIBRARY_BODY_BYTES = MAX_PLAN_JSON_BYTES + 16_384;

interface LibraryPlanRow extends PlanRow {
  meta_icon: string | null;
  meta_folder_id: string | null;
  meta_closed: number | null;
  meta_favorite: number | null;
  meta_order: number | null;
  meta_community_plan_id: string | null;
  meta_updated_at: number | null;
}

interface LibraryFolderRow {
  id: string;
  owner_id: string;
  name: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

const DESIGN_SELECT = `SELECT plans.*,
  library_design_meta.icon AS meta_icon,
  library_design_meta.folder_id AS meta_folder_id,
  library_design_meta.closed AS meta_closed,
  library_design_meta.favorite AS meta_favorite,
  library_design_meta."order" AS meta_order,
  library_design_meta.community_plan_id AS meta_community_plan_id,
  library_design_meta.updated_at AS meta_updated_at
  FROM plans LEFT JOIN library_design_meta ON library_design_meta.plan_id = plans.id`;

export function isLibraryPath(pathname: string): boolean {
  return pathname === "/api/library" || pathname.startsWith("/api/library/");
}

export async function handleLibrary(request: Request, env: LibraryEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/library") {
    return request.method === "GET" ? listLibrary(request, env) : methodNotAllowed("GET");
  }

  const design = pathname.match(/^\/api\/library\/designs\/([^/]+)$/);
  if (design && ID.test(design[1]!)) {
    const id = design[1]!;
    if (request.method === "GET") return getLibraryDesign(request, env, id);
    if (request.method === "PUT") return putLibraryDesign(request, env, id);
    if (request.method === "DELETE") return deleteLibraryDesign(request, env, id);
    return methodNotAllowed("GET, PUT, DELETE");
  }

  const folder = pathname.match(/^\/api\/library\/folders\/([^/]+)$/);
  if (folder && ID.test(folder[1]!)) {
    const id = folder[1]!;
    if (request.method === "PUT") return putLibraryFolder(request, env, id);
    if (request.method === "DELETE") return deleteLibraryFolder(request, env, id);
    return methodNotAllowed("PUT, DELETE");
  }
  return fail("not-found");
}

function storageError(): Response {
  console.error("library: storage operation failed");
  return fail("unavailable");
}

async function checkRequest(request: Request, env: LibraryEnv): Promise<Response | null> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) return origin;
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  if (!(await env.LIBRARY_LIMIT_PER_IP.limit({ key: ip || "no-address" })).success) {
    return fail("rate-limited");
  }
  if (!(await env.LIBRARY_LIMIT_GLOBAL.limit({ key: "site" })).success) {
    return fail("rate-limited");
  }
  return null;
}

async function requireUser(
  request: Request,
  env: LibraryEnv,
): Promise<{ user: SessionUserRow } | Response> {
  try {
    const user = await getSessionUser(request, env);
    return user ? { user } : fail("unauthorized");
  } catch {
    return storageError();
  }
}

async function readJson(request: Request): Promise<unknown | Response> {
  if (!isJson(request.headers.get("Content-Type"))) {
    return fail("unsupported-media-type");
  }
  const bytes = await readCapped(request, MAX_LIBRARY_BODY_BYTES);
  if (bytes === "too-large") return fail("too-large");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("bad-json");
  }
}

async function parseDesignBody(
  request: Request,
): Promise<{ data: LibraryDesignUpsert } | Response> {
  const raw = await readJson(request);
  if (raw instanceof Response) return raw;
  const parsed = libraryDesignUpsertSchema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail("invalid");
}

async function parseFolderBody(
  request: Request,
): Promise<{ data: LibraryFolderUpsert } | Response> {
  const raw = await readJson(request);
  if (raw instanceof Response) return raw;
  const parsed = libraryFolderUpsertSchema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail("invalid");
}

function iso(value: number): string {
  return new Date(value).toISOString();
}

function icon(value: string | null): EntryIcon | null {
  if (!value) return null;
  try {
    const parsed = entryIconSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function remoteDesign(row: LibraryPlanRow): RemoteDesignMeta {
  const deletedAt = row.deleted_at;
  const updatedAt = Math.max(row.updated_at, row.meta_updated_at ?? 0, deletedAt ?? 0);
  return {
    id: row.id,
    name: row.name,
    icon: icon(row.meta_icon),
    folderId: row.meta_folder_id ?? null,
    closed: Boolean(row.meta_closed),
    favorite: Boolean(row.meta_favorite),
    order: row.meta_order ?? null,
    communityPlanId: row.meta_community_plan_id ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(updatedAt),
    planUpdatedAt: iso(row.updated_at),
    deletedAt: deletedAt === null ? null : iso(deletedAt),
  };
}

function remoteFolder(row: LibraryFolderRow): RemoteFolder {
  return {
    id: row.id,
    name: row.name,
    createdAt: iso(row.created_at),
    updatedAt: iso(Math.max(row.updated_at, row.deleted_at ?? 0)),
    deletedAt: row.deleted_at === null ? null : iso(row.deleted_at),
  };
}

async function designRow(
  env: D1Database,
  id: string,
  ownerId: string,
): Promise<LibraryPlanRow | null> {
  return env
    .prepare(`${DESIGN_SELECT} WHERE plans.id = ? AND plans.owner_id = ?`)
    .bind(id, ownerId)
    .first<LibraryPlanRow>();
}

async function folderRow(
  env: D1Database,
  id: string,
  ownerId: string,
): Promise<LibraryFolderRow | null> {
  return env
    .prepare("SELECT * FROM library_folders WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId)
    .first<LibraryFolderRow>();
}

async function listLibrary(request: Request, env: LibraryEnv): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  try {
    const [designs, folders] = await Promise.all([
      env.DB.prepare(
        `${DESIGN_SELECT} WHERE plans.owner_id = ? ORDER BY plans.updated_at DESC LIMIT 1000`,
      )
        .bind(auth.user.id)
        .all<LibraryPlanRow>(),
      env.DB.prepare(
        "SELECT * FROM library_folders WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 500",
      )
        .bind(auth.user.id)
        .all<LibraryFolderRow>(),
    ]);
    return apiResponse({
      ok: true,
      designs: designs.results.map(remoteDesign),
      folders: folders.results.map(remoteFolder),
    });
  } catch {
    return storageError();
  }
}

async function getLibraryDesign(request: Request, env: LibraryEnv, id: string): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  try {
    const row = await designRow(env.DB, id, auth.user.id);
    if (!row || row.deleted_at !== null) return fail("not-found");
    const project = await readProject(env, row);
    return project
      ? apiResponse({ ok: true, design: remoteDesign(row), plan: project })
      : fail("not-found");
  } catch {
    return storageError();
  }
}

async function putLibraryDesign(request: Request, env: LibraryEnv, id: string): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  const parsed = await parseDesignBody(request);
  if (parsed instanceof Response) return parsed;
  const body = parsed.data;

  try {
    let existing = await designRow(env.DB, id, auth.user.id);
    const wasMissing = !existing;
    if (existing) {
      const current = remoteDesign(existing);
      if (Date.parse(current.updatedAt) > Date.parse(body.updatedAt)) {
        return apiResponse({ ok: true, design: current, behind: true });
      }
    }
    if (!existing && body.plan === undefined) return fail("invalid");

    if (body.folderId) {
      const folder = await env.DB.prepare(
        "SELECT 1 FROM library_folders WHERE id = ? AND owner_id = ? AND deleted_at IS NULL",
      )
        .bind(body.folderId, auth.user.id)
        .first();
      if (!folder) return fail("invalid");
    }

    if (body.plan !== undefined) {
      if (!parseProject(body.plan)) return fail("invalid");
      if (existing?.deleted_at != null) {
        await env.DB.prepare("UPDATE plans SET deleted_at = NULL WHERE id = ? AND owner_id = ?")
          .bind(id, auth.user.id)
          .run();
      }
      const headers = new Headers(request.headers);
      headers.set("Content-Type", "application/json");
      headers.delete("Content-Length");
      const planRequest = new Request(
        new URL(existing ? `/api/plans/${id}` : "/api/plans", request.url),
        {
          method: existing ? "PUT" : "POST",
          headers,
          body: JSON.stringify({ id, name: body.name, plan: body.plan }),
        },
      );
      const written = await handlePlans(planRequest, env);
      if (!written.ok) return written;
      existing = await designRow(env.DB, id, auth.user.id);
    } else if (existing?.deleted_at != null) {
      await env.DB.prepare("UPDATE plans SET deleted_at = NULL WHERE id = ? AND owner_id = ?")
        .bind(id, auth.user.id)
        .run();
    }

    const row = await designRow(env.DB, id, auth.user.id);
    if (!row) return storageError();
    const planAt = body.plan !== undefined ? Date.parse(body.planUpdatedAt) : row.updated_at;
    const updatedAt = Date.parse(body.updatedAt);
    if (body.plan === undefined) {
      await env.DB.prepare("UPDATE plans SET name = ? WHERE id = ? AND owner_id = ?")
        .bind(body.name, id, auth.user.id)
        .run();
    }
    if (body.plan !== undefined) {
      const timestampUpdate = wasMissing
        ? env.DB.prepare(
            "UPDATE plans SET created_at = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
          ).bind(Date.parse(body.createdAt), planAt, id, auth.user.id)
        : env.DB.prepare("UPDATE plans SET updated_at = ? WHERE id = ? AND owner_id = ?").bind(
            planAt,
            id,
            auth.user.id,
          );
      await timestampUpdate.run();
    }
    await env.DB.prepare(
      `INSERT INTO library_design_meta
        (plan_id, icon, folder_id, closed, favorite, "order", community_plan_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(plan_id) DO UPDATE SET
        icon = excluded.icon, folder_id = excluded.folder_id, closed = excluded.closed,
        favorite = excluded.favorite, "order" = excluded."order",
        community_plan_id = excluded.community_plan_id, updated_at = excluded.updated_at`,
    )
      .bind(
        id,
        body.icon ? JSON.stringify(body.icon) : null,
        body.folderId,
        body.closed ? 1 : 0,
        body.favorite ? 1 : 0,
        body.order,
        body.communityPlanId,
        updatedAt,
      )
      .run();
    const saved = await designRow(env.DB, id, auth.user.id);
    return saved
      ? apiResponse({ ok: true, design: remoteDesign(saved), behind: false })
      : storageError();
  } catch {
    return storageError();
  }
}

async function deleteLibraryDesign(
  request: Request,
  env: LibraryEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  try {
    const row = await designRow(env.DB, id, auth.user.id);
    if (!row) return apiResponse({ ok: true });
    if (row.deleted_at === null) {
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare("UPDATE plans SET deleted_at = ? WHERE id = ? AND owner_id = ?").bind(
          now,
          id,
          auth.user.id,
        ),
        env.DB.prepare("UPDATE library_design_meta SET updated_at = ? WHERE plan_id = ?").bind(
          now,
          id,
        ),
      ]);
    }
    return apiResponse({ ok: true });
  } catch {
    return storageError();
  }
}

async function putLibraryFolder(request: Request, env: LibraryEnv, id: string): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  const parsed = await parseFolderBody(request);
  if (parsed instanceof Response) return parsed;
  const body = parsed.data;
  try {
    const existing = await folderRow(env.DB, id, auth.user.id);
    if (existing) {
      const current = remoteFolder(existing);
      if (Date.parse(current.updatedAt) > Date.parse(body.updatedAt)) {
        return apiResponse({ ok: true, folder: current, behind: true });
      }
    }
    const createdAt = Date.parse(body.createdAt);
    const updatedAt = Date.parse(body.updatedAt);
    if (existing) {
      await env.DB.prepare(
        "UPDATE library_folders SET name = ?, updated_at = ?, deleted_at = NULL WHERE id = ? AND owner_id = ?",
      )
        .bind(body.name, updatedAt, id, auth.user.id)
        .run();
    } else {
      await env.DB.prepare(
        "INSERT INTO library_folders (id, owner_id, name, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)",
      )
        .bind(id, auth.user.id, body.name, createdAt, updatedAt)
        .run();
    }
    const saved = await folderRow(env.DB, id, auth.user.id);
    return saved
      ? apiResponse({ ok: true, folder: remoteFolder(saved), behind: false })
      : storageError();
  } catch {
    return storageError();
  }
}

async function deleteLibraryFolder(
  request: Request,
  env: LibraryEnv,
  id: string,
): Promise<Response> {
  const failure = await checkRequest(request, env);
  if (failure) return failure;
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  try {
    const row = await folderRow(env.DB, id, auth.user.id);
    if (!row) return apiResponse({ ok: true });
    if (row.deleted_at === null) {
      const now = Date.now();
      await env.DB.prepare(
        "UPDATE library_folders SET deleted_at = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
      )
        .bind(now, now, id, auth.user.id)
        .run();
    }
    return apiResponse({ ok: true });
  } catch {
    return storageError();
  }
}
