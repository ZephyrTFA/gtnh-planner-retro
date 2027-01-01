"use client";

import type { FactoryProject } from "@/lib/model/types";
import type { HostedPlanMeta, HostedPlanRevisionMeta } from "@/lib/requests/plan-schema";

export interface HostedPlanPayload {
  plan: HostedPlanMeta;
  project: FactoryProject;
}

export interface HostedPlanRevisionPayload {
  revision: HostedPlanRevisionMeta;
  project: FactoryProject;
}

export class HostedPlanRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "HostedPlanRequestError";
  }
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => undefined)) as
    | (T & { error?: string })
    | undefined;
  if (!response.ok || !body) {
    throw new HostedPlanRequestError(
      body?.error ?? `Request failed (${response.status})`,
      response.status,
    );
  }
  return body;
}

export async function createHostedPlan(
  project: FactoryProject,
  name?: string,
  id?: string,
): Promise<HostedPlanMeta> {
  const response = await fetch("/api/plans", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...(id ? { id } : {}), name: name ?? project.name, plan: project }),
  });
  const body = await parseJsonOrThrow<{ ok: true; plan: HostedPlanMeta }>(response);
  return body.plan;
}

export async function updateHostedPlan(
  id: string,
  project: FactoryProject,
  name?: string,
): Promise<HostedPlanMeta> {
  const response = await fetch(`/api/plans/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...(name ? { name } : {}), plan: project }),
  });
  const body = await parseJsonOrThrow<{ ok: true; plan: HostedPlanMeta }>(response);
  return body.plan;
}

export async function listHostedPlans(): Promise<HostedPlanMeta[]> {
  const response = await fetch("/api/plans", { cache: "no-store" });
  const body = await parseJsonOrThrow<{ ok: true; plans: HostedPlanMeta[] }>(response);
  return body.plans;
}

export async function getHostedPlan(id: string): Promise<HostedPlanPayload> {
  const response = await fetch(`/api/plans/${encodeURIComponent(id)}`, { cache: "no-store" });
  const body = await parseJsonOrThrow<{ ok: true; plan: HostedPlanMeta; project: FactoryProject }>(
    response,
  );
  return { plan: body.plan, project: body.project };
}

export async function getSharedHostedPlan(shortId: string): Promise<HostedPlanPayload> {
  const response = await fetch(`/api/plans/shared/${encodeURIComponent(shortId)}`, {
    cache: "no-store",
  });
  const body = await parseJsonOrThrow<{ ok: true; plan: HostedPlanMeta; project: FactoryProject }>(
    response,
  );
  return { plan: body.plan, project: body.project };
}

export async function listHostedPlanRevisions(id: string): Promise<HostedPlanRevisionMeta[]> {
  const response = await fetch(`/api/plans/${encodeURIComponent(id)}/revisions`, {
    cache: "no-store",
  });
  const body = await parseJsonOrThrow<{ ok: true; revisions: HostedPlanRevisionMeta[] }>(response);
  return body.revisions;
}

export async function getHostedPlanRevision(
  id: string,
  revision: number,
): Promise<HostedPlanRevisionPayload> {
  const response = await fetch(`/api/plans/${encodeURIComponent(id)}/revisions/${revision}`, {
    cache: "no-store",
  });
  const body = await parseJsonOrThrow<{
    ok: true;
    revision: HostedPlanRevisionMeta;
    project: FactoryProject;
  }>(response);
  return { revision: body.revision, project: body.project };
}

export async function deleteHostedPlan(id: string): Promise<void> {
  const response = await fetch(`/api/plans/${encodeURIComponent(id)}`, { method: "DELETE" });
  await parseJsonOrThrow<{ ok: true }>(response);
}

export function hostedPlanLink(shortId: string, origin?: string): string {
  const base = origin ?? (typeof window === "undefined" ? "" : window.location.origin);
  return `${base}/?plan=${encodeURIComponent(shortId)}`;
}
