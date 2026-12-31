import { CloudflareCallbackPage } from "@src/components/organizations/CloudflareCallbackPage/CloudflareCallbackPage";
import { defineServerSideProps } from "@src/lib/nextjs/defineServerSideProps/defineServerSideProps";
import { isFeatureEnabled } from "@src/lib/nextjs/pageGuards/pageGuards";

export default CloudflareCallbackPage;

export const getServerSideProps = defineServerSideProps({
  route: "/organization/cloudflare/callback",
  if: context => isFeatureEnabled("deployment_failover", context)
});
