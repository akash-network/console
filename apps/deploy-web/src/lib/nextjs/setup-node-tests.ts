import { vi } from "vitest";

import { installZod3ErrorMessages } from "@src/lib/zod/zod3ErrorMessages/zod3ErrorMessages";

installZod3ErrorMessages();

// Temporary mock config because it validates env variables
// In future it will be removed, when all config references will be accessed via DI
vi.mock("@src/config/server-env.config", () => ({
  serverEnvConfig: {}
}));
