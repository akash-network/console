import { keepCloudflareReturnOutOfAddress } from "@src/lib/cloudflare-return/cloudflareReturn";
import { keepLinkTokensOutOfAddress } from "@src/lib/link-token/linkToken";

keepLinkTokensOutOfAddress();
keepCloudflareReturnOutOfAddress();
