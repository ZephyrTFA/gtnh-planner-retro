import { z } from "zod";
import { entryIconSchema } from "../model/schemas";

const deviceId = z.string().trim().min(1).max(100);
const tags = z.array(z.string()).max(12).optional();

export const communityUploadSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(2000),
    gameVersion: z.string().max(40),
    datasetVersionId: z.string().max(100),
    deviceId,
    plan: z.unknown(),
    tags,
    icon: entryIconSchema.optional(),
  })
  .strict();

export const communityPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().max(2000).optional(),
    tags: tags,
    isPublic: z.boolean().optional(),
    icon: entryIconSchema.nullable().optional(),
    plan: z.unknown().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: "empty patch" });

export const communityVoteSchema = z
  .object({
    deviceId,
    value: z.union([z.literal(1), z.literal(-1)]),
  })
  .strict();

export const communityCommentSchema = z
  .object({
    body: z.string().trim().min(1).max(2000),
  })
  .strict();

export type CommunityUploadBody = z.infer<typeof communityUploadSchema>;
export type CommunityPatchBody = z.infer<typeof communityPatchSchema>;
export type CommunityVoteBody = z.infer<typeof communityVoteSchema>;
export type CommunityCommentBody = z.infer<typeof communityCommentSchema>;
