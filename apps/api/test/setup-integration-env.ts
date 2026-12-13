import "reflect-metadata";

import dotenv from "dotenv";
import dotenvExpand from "dotenv-expand";
import { container } from "tsyringe";

import { installZod3ErrorMessages } from "@src/core/lib/zod3-error-messages/zod3-error-messages";
import { RAW_APP_CONFIG } from "@src/core/providers/raw-app-config.provider";

dotenvExpand.expand(dotenv.config({ path: "env/.env.functional.test" }));
container.register(RAW_APP_CONFIG, { useValue: process.env });
installZod3ErrorMessages();
