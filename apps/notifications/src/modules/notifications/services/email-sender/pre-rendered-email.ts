import escape from "lodash/escape";

export const PRE_RENDERED_EMAIL_PLACEHOLDERS = {
  unsubscribeUrl: "{{unsubscribeUrl}}",
  postalAddress: "{{postalAddress}}"
};

/** A pre-rendered email lays out its own footer, so it marks where the opt-out link and the postal address CAN-SPAM requires go, and they are filled in here. */
export function fillPreRenderedEmail(html: string, { unsubscribe, postalAddress = "" }: { unsubscribe: { url: string }; postalAddress?: string }): string {
  const postalAddressLines = postalAddress.split(/\r?\n/).map(line => escape(line));

  return html
    .replaceAll(PRE_RENDERED_EMAIL_PLACEHOLDERS.unsubscribeUrl, () => escape(unsubscribe.url))
    .replaceAll(PRE_RENDERED_EMAIL_PLACEHOLDERS.postalAddress, () => postalAddressLines.join("<br>"));
}
