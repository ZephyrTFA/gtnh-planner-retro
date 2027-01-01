import { z } from "zod";
import { entryIconSchema } from "../model/schemas";

const timestamp = z
  .string()
  .max(40)
  .refine((value) => Number.isFinite(Date.parse(value)), { message: "invalid timestamp" });

export const libraryDesignUpsertSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    icon: entryIconSchema.nullable(),
    folderId: z.string().max(100).nullable(),
    closed: z.boolean(),
    favorite: z.boolean(),
    order: z.number().int().nullable(),
    communityPlanId: z.string().max(100).nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
    planUpdatedAt: timestamp,
    plan: z.unknown().optional(),
  })
  .strict();

export const libraryFolderUpsertSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .strict();

export type LibraryDesignUpsert = z.infer<typeof libraryDesignUpsertSchema>;
export type LibraryFolderUpsert = z.infer<typeof libraryFolderUpsertSchema>;
