import { useEffect, useState } from "react";

import { takeLinkToken } from "@src/lib/link-token/linkToken";

export function useDeletionLinkToken(): string | null | undefined {
  const [token, setToken] = useState<string | null | undefined>(undefined);

  useEffect(function readTokenFromLink() {
    const linkToken = takeLinkToken();
    setToken(currentToken => currentToken ?? linkToken);
  }, []);

  return token;
}
