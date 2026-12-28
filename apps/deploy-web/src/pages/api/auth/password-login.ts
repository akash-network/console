import { z } from "zod";

import { setAccountCreatedCookie } from "@src/lib/analytics/account-created-cookie";
import { readBrowserId } from "@src/lib/browser-id/browser-id-cookie";
import { readBrowserTimezone } from "@src/lib/browser-timezone/browser-timezone-cookie";
import { defineApiHandler } from "@src/lib/nextjs/defineApiHandler/defineApiHandler";
import { readReferralCode } from "@src/lib/referral/referral-cookie";
import { verifyCaptcha } from "@src/middleware/verify-captcha/verify-captcha";

export default defineApiHandler({
  route: "/api/auth/password-login",
  method: "POST",
  schema: z.object({
    body: z.object({
      email: z.string().email(),
      password: z.string(),
      captchaToken: z.string()
    })
  }),
  async handler(ctx) {
    const { res, req, services, body } = ctx;

    const verification = await verifyCaptcha(body.captchaToken, ctx);
    if (verification.err) return res.status(400).json(verification.val);

    const result = await services.sessionService.signIn({
      email: req.body.email,
      password: req.body.password
    });

    if (result.ok) {
      let isNewUser = false;
      try {
        ({ isNewUser } = await services.sessionService.createLocalUser(result.val, {
          timezone: readBrowserTimezone(req),
          referralCode: readReferralCode(req.cookies),
          browserId: readBrowserId(req.cookies)
        }));
      } catch (error) {
        services.errorHandler.reportError({ error, tags: { category: "auth0" } });
      }

      await services.setSession(req, res, result.val);
      if (isNewUser) setAccountCreatedCookie(res);
      res.status(204).json(null);
      return;
    }

    const { cause, ...errorDetails } = result.val;
    services.logger.warn({
      event: "PASSWORD_LOGIN_ERROR",
      cause: result.val
    });
    return res.status(400).json(errorDetails);
  }
});
