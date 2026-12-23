import { inject, singleton } from "tsyringe";

import { AMPLITUDE, type Amplitude } from "@src/core/providers/amplitude.provider";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

type AnalyticsEvent =
  | "user_registered"
  | "balance_top_up"
  | "balance_top_up_failed"
  | "balance_refund"
  | "first_purchase_bonus_granted"
  | "first_purchase_bonus_window_opened"
  | "first_purchase_bonus_window_email_sent"
  | "auto_recharge_enabled"
  | "auto_recharge_disabled"
  | "trial_started"
  | "account_restricted"
  | "account_restriction_lifted"
  | "account_deletion_started"
  | "account_deletion_blocked"
  | "account_deletion_confirmed"
  | "account_deletion_failed"
  | "bids_received"
  | "onboarding_match_failed"
  | "onboarding_match_cancelled"
  | "onboarding_lease_created"
  | "onboarding_lease_rematched"
  | "gpu_request_created"
  | "gpu_request_first_reply"
  | "gpu_request_offer_published"
  | "gpu_request_accepted"
  | "gpu_request_closed"
  | "referral_signup"
  | "affiliate_commission_held"
  | "affiliate_bonus_held"
  | "affiliate_commission_released"
  | "affiliate_commission_canceled"
  | "affiliate_commission_reversed"
  | "template_deployed"
  | "template_lease_created"
  | "template_still_running_24h"
  | "template_still_running_7d"
  | "template_forked"
  | "lease_created"
  | "lease_create_failed";

@singleton()
export class AnalyticsService {
  private readonly loggerService: ReturnType<CreateLogger>;

  constructor(
    @inject(AMPLITUDE) private readonly amplitude: Amplitude,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.loggerService = createLogger({ context: AnalyticsService.name });
  }

  identify(userId: string, userProperties: Record<string, unknown> = {}) {
    const identifyObj = new this.amplitude.Identify();
    Object.entries(userProperties).forEach(([key, value]) => {
      identifyObj.set(key, value as string | number | boolean | string[] | number[]);
    });
    this.amplitude.identify(identifyObj, {
      user_id: userId
    });
    this.loggerService.debug({ event: "ANALYTICS_USER_IDENTIFIED", userId });
  }

  track(userId: string, eventName: AnalyticsEvent, eventProperties: Record<string, unknown> = {}, options: { insertId?: string } = {}) {
    const amplitudeProperties = eventProperties as Record<string, unknown>;
    this.amplitude.track(eventName, amplitudeProperties, {
      user_id: userId,
      ...(options.insertId && { insert_id: options.insertId })
    });
    this.loggerService.debug({ event: "ANALYTICS_EVENT_REPORTED", userId, eventName });
  }
}
