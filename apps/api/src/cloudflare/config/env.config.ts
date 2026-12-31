import { z } from "zod";

function optionalString() {
  return z.preprocess(value => (value === "" ? undefined : value), z.string().optional());
}

export const envSchema = z.object({
  CLOUDFLARE_OAUTH_CLIENT_ID: optionalString(),
  CLOUDFLARE_OAUTH_CLIENT_SECRET: optionalString()
});

export type CloudflareConfig = z.infer<typeof envSchema>;
