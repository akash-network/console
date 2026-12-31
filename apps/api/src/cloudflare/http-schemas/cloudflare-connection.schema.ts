import { z } from "@hono/zod-openapi";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,255}$/;

export const ConnectCloudflareRequestSchema = z.object({
  data: z.object({
    token: z.string().trim().regex(TOKEN_PATTERN, "This doesn't look like a Cloudflare API token").openapi({
      description: "A Cloudflare API token with Zone Read and DNS Edit on the domains Console may update. It is stored encrypted and never returned."
    })
  })
});

export const CompleteCloudflareAuthorizationRequestSchema = z.object({
  data: z.object({
    code: z.string().min(1).max(2000),
    state: z.string().min(1).max(4000)
  })
});

export const CloudflareAuthorizationResponseSchema = z.object({
  data: z.object({ url: z.string().url().openapi({ description: "Where on Cloudflare the owner authorizes Console. It works for half an hour." }) })
});

const CloudflareConnectionSchema = z.object({
  method: z.enum(["authorization", "api_token"]),
  domains: z.array(z.string()).openapi({ description: "The domains whose DNS records Console may update" }),
  needsReconnecting: z
    .boolean()
    .openapi({ description: "Cloudflare no longer accepts the authorization, so nothing is updated until an owner connects again" }),
  connectedAt: z.string().datetime(),
  tokenExpiresAt: z.string().datetime().nullable()
});

export const CloudflareConnectionResponseSchema = z.object({ data: CloudflareConnectionSchema });
export const FindCloudflareConnectionResponseSchema = z.object({
  data: CloudflareConnectionSchema.nullable(),
  meta: z.object({
    canAuthorize: z.boolean().openapi({ description: "Whether Cloudflare can be connected here by authorizing Console, besides with an API token" })
  })
});

export type ConnectCloudflareRequest = z.infer<typeof ConnectCloudflareRequestSchema>;
export type CompleteCloudflareAuthorizationRequest = z.infer<typeof CompleteCloudflareAuthorizationRequestSchema>;
export type CloudflareAuthorizationResponse = z.infer<typeof CloudflareAuthorizationResponseSchema>;
export type CloudflareConnectionResponse = z.infer<typeof CloudflareConnectionResponseSchema>;
export type FindCloudflareConnectionResponse = z.infer<typeof FindCloudflareConnectionResponseSchema>;
