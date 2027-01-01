import { z } from "zod";

export const PLAN_NAME_MAX = 80;
export const PLAN_SHORT_ID_LENGTH = 12;

export const planWriteSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9-]{1,100}$/).optional(),
    name: z.string().trim().min(1).max(PLAN_NAME_MAX).optional(),
    plan: z.unknown(),
  })
  .strict();

export type PlanWriteBody = z.infer<typeof planWriteSchema>;

export interface HostedPlanMeta {
  id: string;
  shortId: string;
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface HostedPlanRevisionMeta {
  revision: number;
  createdAt: string;
}
