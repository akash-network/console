import { createZodDto } from "nestjs-zod";
import { z } from "zod";

import { ALERT_ACTIVITY_TYPES } from "../services/activity-feed-client/activity-feed-client.service";

export const FeedEntrySchema = z.object({
  type: z.enum(ALERT_ACTIVITY_TYPES),
  alertId: z.guid(),
  userId: z.guid(),
  organizationId: z.guid().nullable(),
  projectId: z.guid().nullable(),
  dedupeKey: z.string().min(1),
  dseq: z.string().min(1).optional(),
  summary: z.string().min(1).optional()
});

/** Dropped rather than rejected when malformed, so a bad feed entry can never stop its email. */
const AlertFeedEntrySchema = FeedEntrySchema.optional().catch(undefined);

/** The one-click URL goes verbatim into an email header, so only printable ASCII without spaces is allowed. */
/** The raw value is checked before `.url()`, which in zod 4 trims and drops tabs and line breaks from the value it passes on. */
const HeaderSafeHttpsUrlSchema = z
  .string()
  .startsWith("https://")
  .regex(/^[\x21-\x7e]+$/, "Must contain only printable ASCII characters and no spaces")
  .url();

export const EmailUnsubscribeSchema = z
  .object({
    url: HeaderSafeHttpsUrlSchema.describe("https URL of the unsubscribe page linked from the email footer"),
    oneClickUrl: HeaderSafeHttpsUrlSchema.describe("https URL of the endpoint that takes the RFC 8058 one-click unsubscribe POST")
  })
  .describe("Marks the email as promotional: it gets an unsubscribe footer, the postal address and one-click unsubscribe headers");

export type EmailUnsubscribe = z.infer<typeof EmailUnsubscribeSchema>;

export const PreRenderedEmailHtmlSchema = z
  .string()
  .min(1)
  .describe(
    "A complete HTML document sent in place of the standard layout, with {{unsubscribeUrl}} and {{postalAddress}} in it filled in on send. Only for a promotional email, so `unsubscribe` is required with it"
  );

export const EmailRecipientSchema = z.string().email().describe("Sends the email to this address alone in place of the channel's addresses");

const NotificationCommandSchema = z.object({
  notificationChannelId: z.string(),
  notificationId: z.string().optional(),
  category: z.string().optional(),
  payload: z.object({
    summary: z.string(),
    description: z.string(),
    code: z.string().optional(),
    html: PreRenderedEmailHtmlSchema.optional(),
    actions: z
      .array(
        z.object({
          label: z.string(),
          url: z.string().url()
        })
      )
      .optional(),
    feedEntry: AlertFeedEntrySchema,
    feedEntries: z.array(AlertFeedEntrySchema).optional().catch(undefined)
  }),
  unsubscribe: EmailUnsubscribeSchema.optional(),
  recipient: EmailRecipientSchema.optional()
});

export type AlertFeedEntry = NonNullable<z.infer<typeof AlertFeedEntrySchema>>;

export class NotificationCommandDto extends createZodDto(NotificationCommandSchema) {}
