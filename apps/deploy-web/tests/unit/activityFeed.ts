import { mock } from "@akashnetwork/dev-config/test/mock";

import type { DEPENDENCIES } from "@src/hooks/useDeploymentStatus/useDeploymentStatus";
import type { Activity } from "@src/queries/useLatestActivitiesQuery";

import { buildUser } from "@tests/seeders/user";

export function activityFeedOf(activities: Activity[]): typeof DEPENDENCIES {
  return {
    useUser: () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user: buildUser() }),
    useActivityFeedQuery: () =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useActivityFeedQuery>>(), {
        data: { activities, unseenCount: 0, newestCreatedAt: activities[0]?.createdAt },
        isFetchedAfterMount: true
      })
  };
}
