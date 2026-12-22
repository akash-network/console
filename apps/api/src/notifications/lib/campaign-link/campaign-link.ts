/** Tags a link in a marketing email so analytics attributes the visit to the campaign, and to the button through `content`. */
export function campaignLink(url: string, { campaign, content }: { campaign: string; content: string }): string {
  const link = new URL(url);
  link.searchParams.set("utm_source", "email");
  link.searchParams.set("utm_medium", "email");
  link.searchParams.set("utm_campaign", campaign);
  link.searchParams.set("utm_content", content);

  return link.toString();
}
