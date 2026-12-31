import { campaignLink } from "@src/notifications/lib/campaign-link/campaign-link";
import type { UserOutput } from "@src/user/repositories";
import { renderYearRecapEmail } from "@src/year-recap/lib/year-recap-email/year-recap-email";
import type { YearRecapView } from "@src/year-recap/lib/year-recap-view/year-recap-view";
import type { CreateNotificationInput } from "../notification/notification.service";

/** The notifications service fills these in on send, as it is what holds the unsubscribe link and the postal address. */
export const PRE_RENDERED_EMAIL_PLACEHOLDERS = {
  unsubscribeUrl: "{{unsubscribeUrl}}",
  postalAddress: "{{postalAddress}}"
};

export function yearRecapNotificationId(year: number, userId: string): string {
  return `yearRecap.${year}.${userId}`;
}

export function yearRecapNotification(user: Pick<UserOutput, "id" | "email">, vars: { view: YearRecapView; consoleUrl: string }): CreateNotificationInput {
  const { view } = vars;
  const link = (path: string, content: string) => campaignLink(`${vars.consoleUrl}${path}`, { campaign: `year-recap-${view.year}`, content });

  return {
    notificationId: yearRecapNotificationId(view.year, user.id),
    payload: {
      summary: `Your ${view.year} on Akash Console`,
      description: `You created ${view.deployments} deployment${view.deployments === "1" ? "" : "s"} on Akash Console in ${view.year}.`,
      html: renderYearRecapEmail(view, {
        consoleUrl: link("/", "open-console"),
        newDeploymentUrl: link("/new-deployment", "deploy-now"),
        preferencesUrl: link("/user/settings", "email-preferences"),
        unsubscribeUrl: PRE_RENDERED_EMAIL_PLACEHOLDERS.unsubscribeUrl,
        postalAddressHtml: PRE_RENDERED_EMAIL_PLACEHOLDERS.postalAddress
      })
    },
    user: { id: user.id, email: user.email }
  };
}
