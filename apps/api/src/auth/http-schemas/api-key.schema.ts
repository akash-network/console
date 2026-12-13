import { z } from "@hono/zod-openapi";

import { isWithinMaxApiKeyLifetime, MAX_API_KEY_LIFETIME_DAYS } from "@src/auth/lib/api-key-lifetime/api-key-lifetime";
import { isoDateTime } from "@src/core/lib/iso-date-time/iso-date-time";
import { readableName } from "@src/core/lib/readable-text/readable-text";

export const ApiKeyHiddenSchema = z.object({
  id: z.guid(),
  name: z.string(),
  expiresAt: isoDateTime().nullable(),
  createdAt: isoDateTime(),
  updatedAt: isoDateTime(),
  lastUsedAt: isoDateTime().nullable(),
  keyFormat: z.string(),
  organizationId: z.guid().nullable().openapi({
    description: "The organization the key acts in. Null for a key created before organizations, which acts in its owner's personal organization."
  }),
  projectId: z.guid().nullable().openapi({ description: "The only project the key reaches, or null when it reaches every project its owner can." })
});

export const ApiKeyVisibleSchema = ApiKeyHiddenSchema.extend({
  apiKey: z.string()
});

const ApiKeyNameSchema = readableName(z.string());

export const CreateApiKeySchema = z.object({
  name: ApiKeyNameSchema,
  expiresAt: isoDateTime()
    .transform(str => new Date(str))
    .refine(date => date > new Date(), {
      message: "Expiration date must be in the future"
    })
    .refine(date => isWithinMaxApiKeyLifetime(date, new Date()), {
      message: "Expiration date must be at most 1 year from now"
    })
    .optional()
    .openapi({
      description: `When the key stops working, at most ${MAX_API_KEY_LIFETIME_DAYS} days from now. Defaults to ${MAX_API_KEY_LIFETIME_DAYS} days from creation.`
    }),
  projectId: z.guid().optional().openapi({ description: "Limits the key to one project of the organization it is created in." })
});

export const UpdateApiKeySchema = z.object({
  name: ApiKeyNameSchema.optional()
});

export const FindApiKeyParamsSchema = z.object({
  id: z.guid()
});

export const ListApiKeysResponseSchema = z.object({
  data: z.array(ApiKeyHiddenSchema)
});

export const ApiKeyVisibleResponseSchema = z.object({
  data: ApiKeyVisibleSchema
});

export const ApiKeyHiddenResponseSchema = z.object({
  data: ApiKeyHiddenSchema
});

export const CreateApiKeyRequestSchema = z.object({
  data: CreateApiKeySchema
});

export const UpdateApiKeyRequestSchema = z.object({
  data: UpdateApiKeySchema
});

export type ListApiKeysResponse = z.infer<typeof ListApiKeysResponseSchema>;
export type ApiKeyVisibleResponse = z.infer<typeof ApiKeyVisibleResponseSchema>;
export type ApiKeyHiddenResponse = z.infer<typeof ApiKeyHiddenResponseSchema>;
export type CreateApiKeyRequest = z.infer<typeof CreateApiKeyRequestSchema>;
export type UpdateApiKeyRequest = z.infer<typeof UpdateApiKeyRequestSchema>;
