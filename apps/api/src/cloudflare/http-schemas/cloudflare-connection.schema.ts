import { z } from "@hono/zod-openapi";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,255}$/;

export const ConnectCloudflareRequestSchema = z.object({
  data: z.object({
    token: z
      .string()
      .trim()
      .regex(TOKEN_PATTERN, "This doesn't look like a Cloudflare API token")
      .openapi({
        description: "A Cloudflare API token with Zone Read and DNS Edit on the domains Console may update. It is stored encrypted and never returned."
      })
  })
});

const CloudflareConnectionSchema = z.object({
  domains: z.array(z.string()).openapi({ description: "The domains whose DNS records Console may update" }),
  connectedAt: z.string().datetime(),
  tokenExpiresAt: z.string().datetime().nullable()
});

export const CloudflareConnectionResponseSchema = z.object({ data: CloudflareConnectionSchema });
export const FindCloudflareConnectionResponseSchema = z.object({ data: CloudflareConnectionSchema.nullable() });

export type ConnectCloudflareRequest = z.infer<typeof ConnectCloudflareRequestSchema>;
export type CloudflareConnectionResponse = z.infer<typeof CloudflareConnectionResponseSchema>;
export type FindCloudflareConnectionResponse = z.infer<typeof FindCloudflareConnectionResponseSchema>;
