import { mock } from "@akashnetwork/dev-config/test/mock";
import type { LoggerService } from "@akashnetwork/logging";
import { describe, expect, it, vi } from "bun:test";
import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";

import type { Session } from "@src/lib/auth0";
import { AccessTokenError, AccessTokenErrorCode } from "@src/lib/auth0";
import { services } from "@src/services/app-di-container/server-di-container.service";
import type { ErrorHandlerService } from "@src/services/error-handler/error-handler.service";
import type { NextApiRequestWithServices } from "./defineApiHandler";
import { defineApiHandler, REQ_SERVICES_KEY } from "./defineApiHandler";

describe("defineApiHandler", () => {
  it("creates a handler that calls the provided handler function", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const req = createRequest({
      query: { a: "1" },
      body: { b: "2" }
    });
    const res = mock<NextApiResponse>();
    const customServices = {
      userTracker: mock<typeof services.userTracker>(),
      getSession: vi.fn(async () => null)
    };
    await setup({
      context: {
        req,
        res,
        services: customServices
      },
      handler
    });

    expect(handler).toHaveBeenCalledWith({
      req,
      res,
      services: { ...services, ...customServices },
      query: req.query,
      body: req.body,
      session: null
    });
  });

  it("tracks current user", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const req = createRequest({
      query: { a: "1" },
      body: { b: "2" }
    });

    const res = mock<NextApiResponse>();
    const session: Session = {
      user: {
        id: "123"
      }
    };
    const customServices = {
      userTracker: mock<typeof services.userTracker>(),
      getSession: vi.fn(async () => session)
    };
    await setup({
      context: {
        req,
        res,
        services: customServices
      },
      handler
    });

    expect(customServices.userTracker.track).toHaveBeenCalledWith(session.user);
    expect(customServices.getSession).toHaveBeenCalledWith(req, res);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        session
      })
    );
  });

  it("validates request with schema when provided", async () => {
    const schema = z.object({
      query: z.object({
        id: z.string()
      }),
      body: z.object({
        name: z.string(),
        age: z.string().transform(Number)
      })
    });

    const handler = vi.fn().mockResolvedValue(undefined);
    const req = createRequest({
      query: { id: "123" },
      body: { name: "test", age: "10" }
    });

    await setup({
      schema,
      handler,
      context: {
        req
      }
    });

    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        req,
        query: { id: "123" },
        body: { name: "test", age: 10 }
      })
    );
  });

  it("clears appSession cookies and passes session=null to handler when getSession throws an invalid session error", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const logger = mock<LoggerService>();
    const req = createRequest({
      url: "/api/proxy/v1/tx",
      cookies: { appSession: "stale", "appSession.0": "stale-0", other: "keep" }
    });
    const res = mock<NextApiResponse>();

    await setup({
      handler,
      context: {
        req,
        res,
        services: {
          logger,
          getSession: vi.fn(async () => {
            throw new AccessTokenError(AccessTokenErrorCode.FAILED_REFRESH_GRANT, "refresh failed");
          })
        }
      }
    });

    expect(res.setHeader).toHaveBeenCalledWith(
      "Set-Cookie",
      expect.arrayContaining([
        expect.stringMatching(/^appSession=;.*Expires=Thu, 01 Jan 1970/),
        expect.stringMatching(/^appSession\.0=;.*Expires=Thu, 01 Jan 1970/)
      ])
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "API_SESSION_INVALID" }));
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ session: null }));
  });

  it("clears appSession cookies when access token is expired", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const req = createRequest({
      url: "/api/proxy/v1/tx",
      cookies: { appSession: "stale" }
    });
    const res = mock<NextApiResponse>();

    await setup({
      handler,
      context: {
        req,
        res,
        services: {
          logger: mock<LoggerService>(),
          getSession: vi.fn(async () => {
            throw new AccessTokenError(AccessTokenErrorCode.EXPIRED_ACCESS_TOKEN, "expired");
          })
        }
      }
    });

    expect(res.setHeader).toHaveBeenCalledWith("Set-Cookie", expect.arrayContaining([expect.stringMatching(/^appSession=;/)]));
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ session: null }));
  });

  it("reports unexpected getSession errors and passes session=null to handler", async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    const errorHandler = mock<ErrorHandlerService>();
    const error = new Error("decryption boom");
    const req = createRequest({ cookies: {} });
    const res = mock<NextApiResponse>();

    await setup({
      handler,
      context: {
        req,
        res,
        services: {
          errorHandler,
          getSession: vi.fn(async () => {
            throw error;
          })
        }
      }
    });

    expect(errorHandler.reportError).toHaveBeenCalledWith({
      error,
      tags: { category: "auth0", event: "API_GET_SESSION_ERROR" }
    });
    expect(res.setHeader).not.toHaveBeenCalledWith("Set-Cookie", expect.anything());
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ session: null }));
  });

  it("reports an error the handler throws and answers 500 instead of letting it escape", async () => {
    const errorHandler = mock<ErrorHandlerService>();
    const error = new Error("upstream unavailable");
    const res = mock<NextApiResponse>({ headersSent: false });
    res.status.mockReturnValue(res);

    await setup({
      handler: vi.fn().mockRejectedValue(error),
      context: { res, services: { errorHandler } }
    });

    expect(errorHandler.reportError).toHaveBeenCalledWith({ error, tags: { event: "API_HANDLER_ERROR" } });
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.end).toHaveBeenCalledWith("Internal Server Error");
  });

  it("reports an error the handler throws after it started answering without answering again", async () => {
    const errorHandler = mock<ErrorHandlerService>();
    const error = new Error("stream broke");
    const res = mock<NextApiResponse>({ headersSent: true });

    await setup({
      handler: vi.fn().mockRejectedValue(error),
      context: { res, services: { errorHandler } }
    });

    expect(errorHandler.reportError).toHaveBeenCalledWith({ error, tags: { event: "API_HANDLER_ERROR" } });
    expect(res.status).not.toHaveBeenCalled();
  });

  it("returns 400 error and logs warning when schema validation fails", async () => {
    const schema = z.object({
      query: z.object({
        id: z.string()
      }),
      body: z.object({
        name: z.string()
      })
    });

    const handler = vi.fn();
    const logger = mock<LoggerService>();
    const req = createRequest({
      query: { id: "123" },
      body: { invalid: "data" }
    });
    const res = mock<NextApiResponse>();

    await setup({
      schema,
      handler,
      context: {
        req,
        res,
        services: {
          logger
        }
      }
    });

    expect(handler).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      errors: expect.arrayContaining([
        expect.objectContaining({
          message: expect.any(String),
          path: expect.any(Array)
        })
      ])
    });
    expect(logger.warn).toHaveBeenCalledWith({
      error: expect.any(z.ZodError),
      event: "INVALID_API_REQUEST"
    });
  });

  it("refuses a write another origin sends before looking up the session", async () => {
    const handler = vi.fn();
    const getSession = vi.fn(async () => null);
    const logger = mock<LoggerService>();
    const res = mock<NextApiResponse>({ status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() });

    await setup({
      context: {
        req: createRequest({ method: "POST", url: "/api/test", headers: { "sec-fetch-site": "cross-site", origin: "https://other.example" } }),
        res,
        services: { getSession, logger }
      },
      handler
    });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ message: "Forbidden" });
    expect(handler).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({
      event: "CROSS_ORIGIN_WRITE_REFUSED",
      url: "/api/test",
      origin: "https://other.example",
      fetchSite: "cross-site"
    });
  });

  it("runs a write the console's own page sends", async () => {
    const handler = vi.fn();

    await setup({
      context: { req: createRequest({ method: "POST", headers: { "sec-fetch-site": "same-origin" } }) },
      handler
    });

    expect(handler).toHaveBeenCalled();
  });

  function setup(input: {
    route?: string;
    schema?: z.ZodSchema<any>;
    handler?: (context: any) => Promise<any> | any;
    context?: Partial<{
      req?: NextApiRequest;
      res?: NextApiResponse;
      services?: Partial<typeof services>;
    }>;
  }) {
    const req = input.context?.req || createRequest();
    const res = input.context?.res || mock<NextApiResponse>();

    (req as NextApiRequestWithServices)[REQ_SERVICES_KEY] = {
      ...services,
      getSession: vi.fn(async () => null),
      userTracker: mock<typeof services.userTracker>(),
      ...input.context?.services
    };

    const handler = defineApiHandler({
      route: input.route || "/test",
      schema: input.schema,
      handler: input.handler || (() => {})
    });

    return handler(req, res);
  }

  function createRequest(input?: Partial<NextApiRequest>) {
    const req = mock<NextApiRequest>(input);
    req.headers = input?.headers ?? {
      "content-type": "application/json",
      "x-forwarded-host": "localhost",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-proto": "http"
    };
    return req;
  }
});
