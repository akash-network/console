import { z } from "zod";

import { isoDateTime } from "../utils/isoDateTime";

export const ApiKeyResponseSchema = z.object({
  id: z.guid(),
  name: z.string(),
  expiresAt: isoDateTime().nullable(),
  createdAt: isoDateTime(),
  updatedAt: isoDateTime(),
  lastUsedAt: isoDateTime().nullable(),
  keyFormat: z.string(),
  organizationId: z.guid().nullish(),
  projectId: z.guid().nullish(),
  apiKey: z.string().optional()
});

export const CreateApiKeySchema = z.object({
  name: z.string(),
  expiresAt: isoDateTime()
    .transform(str => new Date(str))
    .refine(date => date > new Date(), {
      message: "Expiration date must be in the future"
    })
    .optional(),
  projectId: z.guid().optional()
});

export const ListApiKeysSchema = z.array(ApiKeyResponseSchema);

export const CreateApiKeyRequestSchema = z.object({
  data: CreateApiKeySchema
});

export type ApiKeyResponse = z.infer<typeof ApiKeyResponseSchema>;
export type CreateApiKeyRequest = z.infer<typeof CreateApiKeyRequestSchema>;
export type ListApiKeys = z.infer<typeof ListApiKeysSchema>;
