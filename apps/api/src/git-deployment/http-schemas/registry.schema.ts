import { z } from "zod";

const MAX_SCOPES = 16;
const MAX_SCOPE_LENGTH = 1024;

export const RegistryTokenQuerySchema = z.object({
  service: z.string().max(255).optional(),
  account: z.string().max(255).optional(),
  scope: z.union([z.string().max(MAX_SCOPE_LENGTH), z.array(z.string().max(MAX_SCOPE_LENGTH)).max(MAX_SCOPES)]).optional()
});

export const RegistryTokenResponseSchema = z.object({
  token: z.string(),
  access_token: z.string(),
  expires_in: z.number().int(),
  issued_at: z.string()
});
