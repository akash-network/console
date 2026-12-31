import { z } from "zod";

import { readBrowserId } from "@src/lib/browser-id/browser-id-cookie";
import { readBrowserTimezone } from "@src/lib/browser-timezone/browser-timezone-cookie";
import { defineApiHandler } from "@src/lib/nextjs/defineApiHandler/defineApiHandler";
import { readReferralCode } from "@src/lib/referral/referral-cookie";

const LOWER_LETTER_REGEX = /\p{Ll}/u;
const UPPER_LETTER_REGEX = /\p{Lu}/u;
const DIGIT_REGEX = /\p{Nd}/u;
const SPECIAL_CHAR_REGEX = /[^\p{L}\p{N}]/u;

export default defineApiHandler({
  route: "/api/auth/password-signup",
  method: "POST",
  schema: z.object({
    body: z.object({
      email: z.string().email(),
      password: z.string().refine(
        password => {
          return (
            password.length >= 8 &&
            UPPER_LETTER_REGEX.test(password) &&
            LOWER_LETTER_REGEX.test(password) &&
            DIGIT_REGEX.test(password) &&
            SPECIAL_CHAR_REGEX.test(password)
          );
        },
        {
          message:
            "Password must be at least 8 characters long and contain at least one uppercase letter, one lowercase letter, one digit and one special character"
        }
      ),
      termsAndConditions: z.boolean().refine(value => value, {
        message: "Please accept the terms and conditions"
      }),
      captchaToken: z.string()
    })
  }),
  async handler(ctx) {
    const { res, req, services, body } = ctx;

    const result = await services.sessionService.signUp({
      email: req.body.email,
      password: req.body.password,
      captchaToken: body.captchaToken,
      testingClientToken: req.headers["x-testing-client-token"] as string | undefined,
      timezone: readBrowserTimezone(req),
      referralCode: readReferralCode(req.cookies),
      browserId: readBrowserId(req.cookies)
    });

    if (result.ok) {
      await services.setSession(req, res, result.val);
      res.status(204).end();
      return;
    }

    const { cause, ...errorDetails } = result.val;

    if (result.val.code === "captcha_verification_failed") {
      services.logger.warn({ event: "CAPTCHA_VERIFICATION_FAILED", cause: result.val });
      return res.status(400).json(errorDetails);
    }

    services.logger.warn({
      event: "PASSWORD_SIGNUP_ERROR",
      cause: result.val
    });

    return res.status(400).json(errorDetails);
  }
});
