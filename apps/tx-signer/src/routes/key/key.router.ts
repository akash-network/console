import { container } from "tsyringe";

import { DerivedKeyController } from "@src/controllers/derived-key/derived-key.controller";
import {
  DerivedPublicKeyRequestInputSchema,
  DerivedPublicKeyResponseOutputSchema,
  DerivedSignatureRequestInputSchema,
  DerivedSignatureResponseOutputSchema
} from "@src/http-schemas/key.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const keyRouter = new OpenApiHonoHandler();

const publicKeyRoute = createRoute({
  method: "post",
  path: "/v1/keys/derived/public-key",
  summary: "Returns the public key of the user wallet derived at an index",
  tags: ["Keys"],
  request: {
    body: { required: true, content: { "application/json": { schema: DerivedPublicKeyRequestInputSchema } } }
  },
  responses: {
    200: {
      description: "Returns the compressed public key in base64",
      content: { "application/json": { schema: DerivedPublicKeyResponseOutputSchema } }
    }
  }
});

keyRouter.openapi(publicKeyRoute, async c => {
  return c.json(await container.resolve(DerivedKeyController).getPublicKey(c.req.valid("json")), 200);
});

const signatureRoute = createRoute({
  method: "post",
  path: "/v1/keys/derived/signature",
  summary: "Signs a SHA-256 digest with the key of the user wallet derived at an index",
  tags: ["Keys"],
  request: {
    body: { required: true, content: { "application/json": { schema: DerivedSignatureRequestInputSchema } } }
  },
  responses: {
    200: {
      description: "Returns the signature in base64, r then s",
      content: { "application/json": { schema: DerivedSignatureResponseOutputSchema } }
    }
  }
});

keyRouter.openapi(signatureRoute, async c => {
  return c.json(await container.resolve(DerivedKeyController).sign(c.req.valid("json")), 200);
});
