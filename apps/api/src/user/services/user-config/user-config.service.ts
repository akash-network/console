import { inject, singleton } from "tsyringe";

import { ConfigService } from "@src/core/services/config/config.service";
import { envSchema, type UserConfig } from "@src/user/config/env.config";
import { USER_CONFIG } from "@src/user/providers/config.provider";

@singleton()
export class UserConfigService extends ConfigService<typeof envSchema> {
  constructor(@inject(USER_CONFIG) config: UserConfig) {
    super({ config });
  }
}
