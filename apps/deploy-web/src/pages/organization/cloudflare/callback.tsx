import { z } from "zod";

import { CloudflareCallbackPage } from "@src/components/organizations/CloudflareCallbackPage/CloudflareCallbackPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";
import { isFeatureEnabled } from "@src/lib/nextjs/pageGuards/pageGuards";

export default CloudflareCallbackPage;

const CloudflareValue = z.string().max(4000).optional();

export const getServerSideProps = defineServerSideProps({
  route: "/organization/cloudflare/callback",
  schema: z.object({ query: z.object({ code: CloudflareValue, state: CloudflareValue, error: CloudflareValue }) }),
  if: context => isFeatureEnabled("deployment_failover", context),
  async handler({ query }) {
    return { props: { code: query.code ?? null, state: query.state ?? null, isDeclined: query.error === "access_denied" } };
  }
});
