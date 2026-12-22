/* v8 ignore start */
import type { AxiosError } from "axios";
import { isAxiosError } from "axios";
import { once } from "lodash";
import type { NextApiRequest, NextApiResponse } from "next";

import { expireActiveOrganizationCookie } from "@src/lib/active-organization/active-organization-cookie";
import { setAccountCreatedCookie } from "@src/lib/analytics/account-created-cookie";
import type { Session } from "@src/lib/auth0";
import { CallbackHandlerError, MissingStateCookieError, MissingStateParamError } from "@src/lib/auth0";
import { handleAuth, handleCallback, handleLogin, handleLogout } from "@src/lib/auth0";
import { clearSessionCookies } from "@src/lib/auth0/clearSessionCookies/clearSessionCookies";
import { getIdentityProviderError } from "@src/lib/auth0/getIdentityProviderError/getIdentityProviderError";
import { getStateMismatchReturnTo } from "@src/lib/auth0/getStateMismatchReturnTo/getStateMismatchReturnTo";
import { isAccessTokenExpired } from "@src/lib/auth0/isAccessTokenExpired/isAccessTokenExpired";
import { isInvalidSessionError } from "@src/lib/auth0/isInvalidSessionError/isInvalidSessionError";
import { loadSessionProfile } from "@src/lib/auth0/loadSessionProfile/loadSessionProfile";
import { readBrowserId } from "@src/lib/browser-id/browser-id-cookie";
import { readBrowserTimezone } from "@src/lib/browser-timezone/browser-timezone-cookie";
import { defineApiHandler } from "@src/lib/nextjs/defineApiHandler/defineApiHandler";
import { readReferralCode } from "@src/lib/referral/referral-cookie";
import type { AppServices } from "@src/services/app-di-container/server-di-container.service";
import { rewriteLocalRedirect } from "@src/services/auth/auth/rewrite-local-redirect";
import type { SeverityLevel } from "@src/services/error-handler/error-handler.service";

export default defineApiHandler({
  route: "/api/auth/[...auth0]",
  async handler({ res, req, services }) {
    await authHandler(services)(req, res);
  }
});

const authHandler = once((services: AppServices) =>
  handleAuth({
    async login(req: NextApiRequest, res: NextApiResponse) {
      if (services.privateConfig.AUTH0_LOCAL_ENABLED && services.privateConfig.AUTH0_REDIRECT_BASE_URL) {
        rewriteLocalRedirect(res, services.privateConfig);
      }

      await handleLogin(req, res, {
        returnTo: req.url ? services.urlReturnToStack.getReturnTo(req.url) : undefined,
        // Reduce the scope to minimize session data
        authorizationParams: {
          scope: "openid profile email offline_access",
          connection: req.query.connection as string | undefined
        }
      });
    },
    async callback(req: NextApiRequest, res: NextApiResponse) {
      try {
        await handleCallback(req, res, {
          afterCallback: async (req: NextApiRequest, res: NextApiResponse, session: Session) => {
            try {
              const { userSettings, isNewUser } = await services.sessionService.createLocalUser(session, {
                timezone: readBrowserTimezone(req),
                referralCode: readReferralCode(req.cookies),
                browserId: readBrowserId(req.cookies)
              });
              session.user = { ...session.user, ...userSettings };
              if (isNewUser) setAccountCreatedCookie(res);
            } catch (error) {
              services.errorHandler.reportError({ error, tags: { category: "auth0" } });
            }

            return session;
          }
        });
      } catch (error) {
        const missingStateEvent = getMissingStateEvent(error);
        if (missingStateEvent) {
          services.logger.warn({ event: missingStateEvent, error });
          res.writeHead(302, { Location: "/login" });
          res.end();
          return;
        }

        const stateMismatchReturnTo = getStateMismatchReturnTo(error);
        if (stateMismatchReturnTo) {
          services.logger.warn({ event: "AUTH_CALLBACK_STATE_MISMATCH", returnToPath: getPathWithoutQuery(stateMismatchReturnTo) });
          res.writeHead(302, { Location: services.urlReturnToStack.createReturnable(stateMismatchReturnTo, "/login?error=provider_login_failed") });
          res.end();
          return;
        }

        const identityProviderError = getIdentityProviderError(error);
        if (identityProviderError?.error === "access_denied") {
          services.logger.info({ event: "AUTH_CALLBACK_ACCESS_DENIED" });
          res.writeHead(302, { Location: "/login" });
          res.end();
          return;
        }

        if (identityProviderError) {
          services.logger.warn({
            event: "AUTH_CALLBACK_IDENTITY_PROVIDER_ERROR",
            error: identityProviderError.error,
            errorDescription: identityProviderError.errorDescription
          });
          res.writeHead(302, { Location: "/login?error=provider_login_failed" });
          res.end();
          return;
        }

        services.errorHandler.reportError({ error, tags: { category: "auth0", event: "AUTH_CALLBACK_ERROR" } });
        res.status(500).send({ message: "An unexpected error occurred during authentication. Please try again later." });
      }
    },
    async logout(req: NextApiRequest, res: NextApiResponse) {
      expireActiveOrganizationCookie(res, new URL(services.privateConfig.AUTH0_BASE_URL));

      if (!services.privateConfig.AUTH0_LOCAL_ENABLED) {
        await handleLogout(req, res);
        return;
      }

      clearSessionCookies(req, res);
      res.writeHead(302, { Location: "/" });
      res.end();
    },
    async profile(req: NextApiRequest, res: NextApiResponse) {
      services.logger.info({ event: "AUTH_PROFILE_REQUEST", url: req.url });
      try {
        const session = await services.getSession(req, res);
        if (!session) {
          services.logger.info({ event: "AUTH_PROFILE_REQUEST_NO_SESSION", url: req.url });
          res.status(401).json({ error: "Not authenticated" });
          return;
        }

        if (isAccessTokenExpired(session)) {
          services.logger.info({ event: "AUTH_PROFILE_REQUEST_ACCESS_TOKEN_EXPIRED", url: req.url });
          res.status(401).json({ error: "Not authenticated" });
          return;
        }

        const profile = await loadSessionProfile(session, services);
        if (profile.err) {
          res.status(401).json({ error: "Not authenticated" });
          return;
        }

        res.json(profile.val);
      } catch (error: unknown) {
        if (isInvalidSessionError(error)) {
          services.logger.warn({ event: "AUTH_SESSION_INVALID", url: req.url });
          clearSessionAndRedirectToLogin(req, res);
          return;
        }
        let severity: SeverityLevel = "error";
        if (isGeneralAxiosError(error)) {
          severity = "warning";
          res.status(400).send({ message: error.message });
        } else {
          res.status(503).send({ message: "An unexpected error occurred. Please try again later." });
        }
        services.errorHandler.reportError({ severity, error, tags: { category: "auth0", event: "AUTH_PROFILE_ERROR" } });
      }
    }
  })
);

function isGeneralAxiosError(error: unknown): error is AxiosError {
  return isAxiosError(error) && !!error?.status && error.status >= 400 && error.status < 500;
}

function getPathWithoutQuery(url: string): string {
  return url.split("?")[0];
}

function getMissingStateEvent(error: unknown) {
  if (!(error instanceof CallbackHandlerError)) return undefined;
  if (error.cause instanceof MissingStateCookieError) return "AUTH_CALLBACK_MISSING_STATE_COOKIE";
  if (error.cause instanceof MissingStateParamError) return "AUTH_CALLBACK_MISSING_STATE_PARAM";
  return undefined;
}

function clearSessionAndRedirectToLogin(req: NextApiRequest, res: NextApiResponse): void {
  clearSessionCookies(req, res);

  const returnTo = encodeURIComponent(req.url || "/");
  const loginUrl = `/api/auth/login?returnTo=${returnTo}`;
  res.writeHead(302, { Location: loginUrl });
  res.end();
}
