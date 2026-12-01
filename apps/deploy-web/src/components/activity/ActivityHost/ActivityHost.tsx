import { useCallback, useEffect, useRef } from "react";
import { Snackbar } from "@akashnetwork/ui/components";
import type { QueryKey } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import upperFirst from "lodash/upperFirst";
import { useRouter } from "next/navigation";
import type { SnackbarKey } from "notistack";
import { useSnackbar } from "notistack";

import {
  type ActivityDestination,
  activityDestinationOf,
  DEPLOY_AGAIN_LABEL,
  SUMMARY_DESTINATION
} from "@src/components/activity/activityDestinations/activityDestinations";
import { deploymentLabelOf, listOf, systemCloseOf } from "@src/components/activity/activityLabels/activityLabels";
import { ActivityToast } from "@src/components/activity/ActivityToast/ActivityToast";
import { useServices } from "@src/context/ServicesProvider";
import { useWallet } from "@src/context/WalletProvider";
import { useMarkAutoDeployStart } from "@src/hooks/useAutoDeployStart/useAutoDeployStart";
import { useCloseBatchesBeingSent } from "@src/hooks/useCloseBatches/useCloseBatches";
import { useDeploymentNames } from "@src/hooks/useDeploymentNames/useDeploymentNames";
import { CLOSED_WHILE_MATCHING } from "@src/hooks/useDeploymentStatus/useDeploymentStatus";
import { useHandledActivityOutcomes } from "@src/hooks/useHandledActivityOutcomes/useHandledActivityOutcomes";
import { useTakeHeldActivityEvents } from "@src/hooks/useHeldActivityEvents/useHeldActivityEvents";
import { type OneClickDeploys, useOneClickDeploys } from "@src/hooks/useOneClickDeploys/useOneClickDeploys";
import { useUser } from "@src/hooks/useUser";
import { QueryKeys } from "@src/queries/queryKeys";
import { type Activity, useLatestActivitiesQuery } from "@src/queries/useLatestActivitiesQuery";
import { UrlService } from "@src/utils/urlUtils";

export const DEPENDENCIES = {
  useUser,
  useWallet,
  useLatestActivitiesQuery,
  useDeploymentNames,
  useCloseBatchesBeingSent,
  useHandledActivityOutcomes,
  useTakeHeldActivityEvents,
  useOneClickDeploys,
  useMarkAutoDeployStart,
  useSnackbar,
  useQueryClient,
  useRouter
};

type FinishedActivity = Activity & { type: Exclude<Activity["type"], `${string}_alert`>; status: "succeeded" | "failed" };

type Announcement = { title: string; subTitle: string; variant: "success" | "info" | "warning" | "error" };

type ToastDestination = ActivityDestination & { autoDeployTemplateId?: string };

type LabelDeployment = (dseq: string | undefined) => string;

type ProgressNotice = { title: string; subTitle: string };

const PROGRESS_NOTICES: Partial<Record<Activity["type"], (activity: Activity, labelDeployment: LabelDeployment) => ProgressNotice>> = {
  deployment_update: ({ meta }, labelDeployment) => ({
    title: `Updating ${labelDeployment(meta.dseq)}`,
    subTitle: "This finishes in the background. We'll let you know when it's done."
  })
};

/** Undefined for an outcome told elsewhere: a deploy that went through is announced once its services are ready. */
const ANNOUNCEMENTS: Record<
  FinishedActivity["type"],
  (activity: FinishedActivity, labelDeployment: LabelDeployment, activities: Activity[]) => Announcement | undefined
> = {
  deployment_close: ({ status, initiator, meta }, labelDeployment) => {
    const deployment = labelDeployment(meta.dseq);

    if (initiator === "system") {
      const { title, detail } = systemCloseOf(deployment, meta.reason);
      return { title, subTitle: detail, variant: "info" };
    }

    return status === "succeeded"
      ? { title: `${upperFirst(deployment)} closed`, subTitle: "It no longer runs or costs anything.", variant: "success" }
      : { title: `Couldn't close ${deployment}`, subTitle: meta.error?.message ?? "Try closing it again.", variant: "error" };
  },
  deployment_create: ({ status, meta }, labelDeployment, activities) => {
    if (status === "succeeded" && isLeasedByConsole(meta.dseq, activities)) return undefined;

    const deployment = labelDeployment(meta.dseq);

    return status === "succeeded"
      ? { title: `${upperFirst(deployment)} created`, subTitle: "Choose a provider to start it.", variant: "success" }
      : { title: `Couldn't create ${deployment}`, subTitle: meta.error?.message ?? "Try creating it again.", variant: "error" };
  },
  deployment_update: ({ status, meta }, labelDeployment) => {
    const deployment = labelDeployment(meta.dseq);

    return status === "succeeded"
      ? { title: `${upperFirst(deployment)} updated`, subTitle: "The new configuration is being applied to it.", variant: "success" }
      : { title: `Couldn't update ${deployment}`, subTitle: meta.error?.message ?? "Try updating it again.", variant: "error" };
  },
  deployment_rename: () => undefined,
  gpu_request_update: () => undefined,
  template_update: () => undefined,
  lease_create: ({ status, meta }, labelDeployment) => {
    if (status === "succeeded" || meta.error?.code === CLOSED_WHILE_MATCHING) return undefined;

    return { title: `Couldn't deploy ${labelDeployment(meta.dseq)}`, subTitle: meta.error?.message ?? "Choose a provider again.", variant: "error" };
  }
};

const BATCH_ANNOUNCEMENTS: Partial<Record<FinishedActivity["type"], (batch: FinishedActivity[], labelDeployment: LabelDeployment) => Announcement>> = {
  deployment_close: (batch, labelDeployment) => {
    const notClosed = batch.filter(activity => activity.status === "failed").map(activity => labelDeployment(activity.meta.dseq));

    if (notClosed.length === 0) {
      return { title: `${batch.length} deployments closed`, subTitle: "They no longer run or cost anything.", variant: "success" };
    }

    if (notClosed.length === batch.length) {
      return { title: `Couldn't close ${batch.length} deployments`, subTitle: `Try closing ${listOf(notClosed)} again.`, variant: "error" };
    }

    return {
      title: `Closed ${batch.length - notClosed.length} of ${batch.length} deployments`,
      subTitle: `Couldn't close ${listOf(notClosed)}.`,
      variant: "warning"
    };
  }
};

/** Tells the user while an update runs in the background and when any background action finishes, wherever they are in the app, and refreshes the data it changed. */
export function ActivityHost({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES }) {
  const { user } = d.useUser();
  const { address } = d.useWallet();
  const { api, analyticsService } = useServices();
  const queryClient = d.useQueryClient();
  const { enqueueSnackbar, closeSnackbar } = d.useSnackbar();
  const router = d.useRouter();
  const { data: activities } = d.useLatestActivitiesQuery({ enabled: !!user?.userId });
  const { getDeploymentName, isLoading: isLoadingDeploymentNames } = d.useDeploymentNames(activities?.map(activity => activity.meta.dseq) ?? []);
  const closeBatchesBeingSent = d.useCloseBatchesBeingSent();
  const { isOutcomeHandled, isFollowedOnItsPage, forgetHandledOutcome } = d.useHandledActivityOutcomes();
  const takeHeldActivityEvents = d.useTakeHeldActivityEvents();
  const oneClickDeploys = d.useOneClickDeploys();
  const markAutoDeployStart = d.useMarkAutoDeployStart();
  const lastSeenStatuses = useRef<Map<string, Activity["status"]>>();
  const batchesToSumUp = useRef(new Set<string>());
  /** Only actions started after this read get a progress toast, so one stuck pending for hours doesn't greet the user with a spinner on every page load. */
  const activityIdsAtFirstRead = useRef<ReadonlySet<string>>();
  /** Dismissed when the host unmounts, because an organization switch remounts it while the snackbar provider above keeps every toast. */
  const progressToastKeys = useRef(new Map<string, SnackbarKey>());
  const labelDeployment = useCallback((dseq: string | undefined) => deploymentLabelOf(getDeploymentName(dseq), dseq), [getDeploymentName]);

  useEffect(
    function dismissProgressToastsWhenUnmounted() {
      const keys = progressToastKeys.current;

      return function dismissProgressToasts() {
        for (const key of keys.values()) closeSnackbar(key);
        keys.clear();
      };
    },
    [closeSnackbar]
  );

  useEffect(
    function showActionsInProgress() {
      if (!activities) return;

      const atFirstRead = (activityIdsAtFirstRead.current ??= new Set(activities.map(({ id }) => id)));
      const startedSinceFirstRead = activities.filter(activity => activity.status === "pending" && !atFirstRead.has(activity.id));
      const runningIds = new Set(startedSinceFirstRead.map(({ id }) => id));

      for (const [activityId, key] of progressToastKeys.current) {
        if (runningIds.has(activityId)) continue;
        closeSnackbar(key);
        progressToastKeys.current.delete(activityId);
      }

      if (isLoadingDeploymentNames) return;

      for (const activity of startedSinceFirstRead) {
        const progressNoticeOf = PROGRESS_NOTICES[activity.type];
        if (!progressNoticeOf || progressToastKeys.current.has(activity.id)) continue;

        const { title, subTitle } = progressNoticeOf(activity, labelDeployment);
        const key = enqueueSnackbar(<Snackbar title={title} subTitle={subTitle} showLoading />, { variant: "info", persist: true });
        progressToastKeys.current.set(activity.id, key);
      }
    },
    [activities, isLoadingDeploymentNames, labelDeployment, enqueueSnackbar, closeSnackbar]
  );

  useEffect(
    function announceFinishedActivities() {
      if (!activities || isLoadingDeploymentNames) return;

      const lastSeen = lastSeenStatuses.current;
      lastSeenStatuses.current = new Map(activities.map(activity => [activity.id, activity.status]));
      if (!lastSeen) {
        refreshOrganizationActivitiesFetchedBefore(lastFinishOf(activities));
        return;
      }

      for (const activity of findFinishedSince(lastSeen, activities)) {
        for (const queryKey of queryKeysChangedBy(activity)) {
          queryClient.invalidateQueries({ queryKey });
        }
        trackHeldEvents(activity);

        if (activity.meta.batchId) {
          batchesToSumUp.current.add(activity.meta.batchId);
          continue;
        }

        const isFollowedToItsEnd = isFollowedOnItsPage(activity);
        const isShownOnItsPage = isFollowedToItsEnd || isOutcomeHandled(activity);
        if (isShownOnItsPage) forgetHandledOutcome(activity);
        if (!isShownOnItsPage || (!isFollowedToItsEnd && lastSeen.has(activity.id))) announceActivity(activity);
      }

      for (const batchId of batchesToSumUp.current) {
        if (closeBatchesBeingSent.has(batchId)) continue;

        const batch = finishedBatchOf(activities, batchId);
        if (!batch) continue;

        batchesToSumUp.current.delete(batchId);
        const [first, ...rest] = batch;
        if (!first) continue;

        const announceBatch = BATCH_ANNOUNCEMENTS[first.type];
        if (rest.length === 0 || !announceBatch) announceActivity(first);
        else announce(announceBatch(batch, labelDeployment), SUMMARY_DESTINATION);
      }

      function announceActivity(activity: FinishedActivity) {
        const announcement = ANNOUNCEMENTS[activity.type](activity, labelDeployment, activities ?? []);
        if (announcement) announce(announcement, toastDestinationOf(activity, oneClickDeploys));
      }

      function announce({ title, subTitle, variant }: Announcement, destination: ToastDestination) {
        const key = enqueueSnackbar(
          <ActivityToast title={title} subTitle={subTitle} iconVariant={variant} actionLabel={destination.label} onAction={() => follow(destination, key)} />,
          { variant }
        );
      }

      function follow({ href, autoDeployTemplateId }: ToastDestination, key: SnackbarKey) {
        if (autoDeployTemplateId) markAutoDeployStart(autoDeployTemplateId);
        router.push(href);
        closeSnackbar(key);
      }

      function trackHeldEvents(activity: FinishedActivity) {
        const heldEvents = takeHeldActivityEvents(activity.id)[activity.status] ?? [];

        for (const { event, properties } of heldEvents) {
          analyticsService.track(event, { ...properties, ...errorCodeOf(activity) });
        }
      }

      /** Only a feed whose data predates the finish is refetched, so a page load that already read the outcome fetches nothing again. */
      function refreshOrganizationActivitiesFetchedBefore(finishedAt: number | undefined) {
        if (finishedAt === undefined) return;

        queryClient.invalidateQueries({
          queryKey: api.v1.listOrganizationActivities.getKey(),
          predicate: ({ state: { dataUpdatedAt } }) => dataUpdatedAt > 0 && dataUpdatedAt < finishedAt
        });
      }

      function queryKeysChangedBy({ meta: { dseq } }: Activity): QueryKey[] {
        return [
          api.v1.listDeployments.getKey(),
          QueryKeys.getWeeklyDeploymentCostKey(),
          api.v1.getSpendRate.getKey(),
          api.v1.listOrganizationActivities.getKey(),
          ...(dseq ? [api.v1.getDeployment.getKey({ dseq }), QueryKeys.getDeploymentSettingKey(dseq)] : []),
          ...(address ? [QueryKeys.getDeploymentListKey(address), QueryKeys.getAllLeasesKey(address), QueryKeys.getBalancesKey(address)] : []),
          ...(address && dseq ? [QueryKeys.getDeploymentDetailKey(address, dseq), QueryKeys.getLeasesKey(address, dseq)] : []),
          ...(user?.id ? [QueryKeys.getManagedWalletKey(user.id)] : [])
        ];
      }
    },
    [
      activities,
      isLoadingDeploymentNames,
      labelDeployment,
      closeBatchesBeingSent,
      isOutcomeHandled,
      isFollowedOnItsPage,
      forgetHandledOutcome,
      takeHeldActivityEvents,
      oneClickDeploys,
      markAutoDeployStart,
      address,
      api,
      analyticsService,
      enqueueSnackbar,
      closeSnackbar,
      router,
      queryClient,
      user?.id
    ]
  );

  return null;
}

/** Console opens the lease creation of a one-click deploy as it settles the create, so there is no provider for the user to choose. */
function isLeasedByConsole(dseq: string | undefined, activities: Activity[]): boolean {
  return !!dseq && activities.some(activity => activity.type === "lease_create" && activity.meta.dseq === dseq);
}

/** A toast's action is a click the user chose, so it may run a one-click deploy this tab sent again on its own, which a link in the feed never does. */
function toastDestinationOf(activity: Activity, oneClickDeploys: OneClickDeploys): ToastDestination {
  const destination = activityDestinationOf(activity);
  const templateId = activity.meta.dseq ? oneClickDeploys.get(activity.meta.dseq) : undefined;
  if (destination.label !== DEPLOY_AGAIN_LABEL || !templateId) return destination;

  return {
    ...destination,
    href: UrlService.configureDeployment({ templateId, sdlStrategy: "default", bidStrategy: "auto" }),
    autoDeployTemplateId: templateId
  };
}

/** Read off `updatedAt`, which marking an action seen also moves, so it is the finish or later and never misses one. */
function lastFinishOf(activities: Activity[]): number | undefined {
  const finishTimes = activities.filter(isFinished).map(({ updatedAt }) => Date.parse(updatedAt));
  return finishTimes.length ? Math.max(...finishTimes) : undefined;
}

/** The code alone, since the message of a failure can echo what the user typed. */
function errorCodeOf({ meta: { error } }: Activity): { errorCode?: string } {
  return error ? { errorCode: error.code } : {};
}

/** An action never seen before counts too, so one that finished between two checks, or a close Console made, is still announced, unless the page that sent it already showed how it ended. */
function findFinishedSince(lastSeenStatuses: Map<string, Activity["status"]>, activities: Activity[]): FinishedActivity[] {
  return activities.filter((activity): activity is FinishedActivity => isFinished(activity) && lastSeenStatuses.get(activity.id) !== activity.status);
}

/** Undefined while any action of the batch is still pending. */
function finishedBatchOf(activities: Activity[], batchId: string): FinishedActivity[] | undefined {
  const batch = activities.filter(activity => activity.meta.batchId === batchId);
  return batch.every(isFinished) ? batch : undefined;
}

/** An alert arrives as `info` with nothing left to finish, so it is never announced and refreshes nothing. */
function isFinished(activity: Activity): activity is FinishedActivity {
  return activity.status === "succeeded" || activity.status === "failed";
}
