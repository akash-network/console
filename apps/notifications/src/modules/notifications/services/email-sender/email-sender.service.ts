import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import sanitizeHtml from "sanitize-html";

import { LoggerService } from "@src/common/services/logger/logger.service";
import { Namespaced } from "@src/lib/types/namespaced-config.type";
import { NotificationEnvConfig } from "@src/modules/notifications/config/env.config";
import type { EmailUnsubscribe } from "@src/modules/notifications/dto/NotificationCommand.dto";
import { SendgridMailClient } from "../sendgrid-mail-client/sendgrid-mail-client.service";
import { type EmailAction, renderEmailLayout } from "./email-layout";
import { fillPreRenderedEmail } from "./pre-rendered-email";

type EmailSendOptions = {
  addresses: string[];
  subject: string;
  content: string;
  userId: string;
  notificationId?: string;
  category?: string;
  actions?: EmailAction[];
  code?: string;
  /** A complete document from a trusted internal caller, sent in place of the standard layout. */
  html?: string;
  unsubscribe?: EmailUnsubscribe;
  receivingReason?: string;
};

function oneClickUnsubscribeHeaders({ oneClickUrl }: EmailUnsubscribe) {
  return {
    "List-Unsubscribe": `<${oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
  };
}

@Injectable()
export class EmailSenderService {
  constructor(
    private readonly sendgridMailClient: SendgridMailClient,
    private readonly configService: ConfigService<Namespaced<"notifications", NotificationEnvConfig>>,
    private readonly loggerService: LoggerService
  ) {
    this.loggerService.setContext(EmailSenderService.name);
  }

  async send(options: EmailSendOptions): Promise<void> {
    const { addresses, userId, subject, notificationId, category, code, unsubscribe } = options;
    const { messageId } = await this.sendgridMailClient.send({
      to: addresses,
      subject,
      html: this.#render(options),
      ...(category && { categories: [category] }),
      ...(unsubscribe && { headers: oneClickUnsubscribeHeaders(unsubscribe) })
    });

    this.loggerService.info({
      event: "EMAIL_SENT",
      notificationId,
      category,
      userId,
      ...(!code && { subject }),
      recipientCount: addresses.length,
      messageId
    });
  }

  #render({ subject, content, actions, code, html, unsubscribe, receivingReason }: EmailSendOptions): string {
    const postalAddress = this.configService.get("notifications.PROMOTIONAL_EMAIL_POSTAL_ADDRESS");

    if (html && unsubscribe) {
      return fillPreRenderedEmail(html, { unsubscribe, postalAddress });
    }

    return renderEmailLayout({
      subject,
      actions,
      code,
      unsubscribe,
      receivingReason,
      postalAddress,
      content: sanitizeHtml(content, {
        allowedTags: ["a", "strong", "p", "br"],
        allowedAttributes: {
          a: ["href"]
        }
      })
    });
  }
}
