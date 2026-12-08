"use client";
import type { FC } from "react";
import { Card, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@akashnetwork/ui/components";
import { cn } from "@akashnetwork/ui/utils";

import type { App } from "@src/components/apps/appBuild/appBuild";
import { AppCard } from "@src/components/apps/AppCard/AppCard";
import { AppRow } from "@src/components/apps/AppRow/AppRow";
import { useProjectAccess } from "@src/hooks/useProjectAccess/useProjectAccess";
import type { DeploymentsViewMode } from "@src/store/deploymentsViewStore";
import type { ListedDeploymentDto } from "@src/types/deployment";
import type { ApiProviderList } from "@src/types/provider";
import { CREATING_STATUS, StatusBadge } from "../DeploymentDetail/DeploymentStatusBadge";
import { DeploymentCard } from "./DeploymentCard";
import { DeploymentRow } from "./DeploymentRow";
import type { CreatingDeployment } from "./useCreatingDeployments";

export const DEPENDENCIES = { useProjectAccess, DeploymentCard, DeploymentRow, AppCard, AppRow };

const LOADING_PLACEHOLDERS = ["first", "second", "third"];

const UNNAMED_CREATING_DEPLOYMENT = "New deployment";

/**
 * The archive renders a second table below this one, and only a fixed layout keeps the two reading as one grid:
 * an auto layout sizes each table to its own rows, which differ by the archive's missing checkbox and its much
 * shorter endpoint text. Under a fixed layout only the header row's widths count, so the columns are declared
 * there and the body cells carry none.
 */
const TABLE_LAYOUT = "table-fixed";

/** The project page's deployments column narrows to 55.5rem beside its aside on a 1280px screen, so this must stay under that. */
const MIN_TABLE_WIDTH = "min-w-[52rem]";

/** Wide enough for the hardware summary's own fixed columns, and for the checkbox the archive's rows leave out. */
const HARDWARE_COLUMN = "w-[14rem]";
const CONTROLS_COLUMN = "w-[6.25rem]";

export interface DeploymentsCollectionProps {
  deployments: ListedDeploymentDto[];
  /** Shown on top and not opened, since their deployments are not on chain for their pages to read yet. */
  creatingDeployments?: CreatingDeployment[];
  /** Git deployments that have no deployment to list yet, shown on top and opened on their own page. */
  unplacedApps?: App[];
  providers: ApiProviderList[] | undefined;
  viewMode: DeploymentsViewMode;
  isLoading?: boolean;
  isSelectable?: boolean;
  selectedIds?: string[];
  closingDseqs?: ReadonlySet<string>;
  onSelect?: (input: { id: string; isShiftPressed: boolean }) => void;
  onDeploymentClosed?: () => void;
  dependencies?: typeof DEPENDENCIES;
}

export const DeploymentsCollection: FC<DeploymentsCollectionProps> = ({
  deployments,
  creatingDeployments = [],
  unplacedApps = [],
  providers,
  viewMode,
  isLoading,
  isSelectable,
  selectedIds,
  closingDseqs,
  onSelect,
  onDeploymentClosed,
  dependencies: d = DEPENDENCIES
}) => {
  const { canManageDeployments } = d.useProjectAccess();
  const itemProps = (deployment: ListedDeploymentDto) => {
    const canManage = canManageDeployments(deployment.projectId);

    return {
      deployment,
      providers,
      isSelectable: isSelectable && canManage,
      canManage,
      isSelected: selectedIds?.includes(deployment.dseq) ?? false,
      isClosing: closingDseqs?.has(deployment.dseq) ?? false,
      onSelect,
      onDeploymentClosed
    };
  };

  if (viewMode === "grid") {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {creatingDeployments.map(deployment => (
          <CreatingCard key={deployment.dseq} deployment={deployment} />
        ))}
        {unplacedApps.map(app => (
          <d.AppCard key={app.id} app={app} />
        ))}
        {isLoading
          ? LOADING_PLACEHOLDERS.map(key => <CardPlaceholder key={key} />)
          : deployments.map(deployment => <d.DeploymentCard key={deployment.dseq} {...itemProps(deployment)} />)}
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-md border bg-card">
      <Table className={cn(MIN_TABLE_WIDTH, TABLE_LAYOUT)}>
        <TableHeader>
          <TableRow>
            <TableHead className="w-52">Status</TableHead>
            <TableHead>Deployment</TableHead>
            <TableHead>Endpoint</TableHead>
            <TableHead className={HARDWARE_COLUMN}>Hardware</TableHead>
            <TableHead className={CONTROLS_COLUMN} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {creatingDeployments.map(deployment => (
            <CreatingRow key={deployment.dseq} deployment={deployment} />
          ))}
          {unplacedApps.map(app => (
            <d.AppRow key={app.id} app={app} />
          ))}
          {isLoading
            ? LOADING_PLACEHOLDERS.map(key => <RowPlaceholder key={key} />)
            : deployments.map(deployment => <d.DeploymentRow key={deployment.dseq} {...itemProps(deployment)} />)}
        </TableBody>
      </Table>
    </div>
  );
};

const CreatingCard: FC<{ deployment: CreatingDeployment }> = ({ deployment }) => (
  <Card className="flex flex-col overflow-hidden">
    <div className="flex items-start justify-between gap-3 p-5">
      <p className="min-w-0 truncate font-semibold">{deployment.name || UNNAMED_CREATING_DEPLOYMENT}</p>
      <StatusBadge label={CREATING_STATUS.label} tone={CREATING_STATUS.tone} className="shrink-0" />
    </div>
  </Card>
);

const CreatingRow: FC<{ deployment: CreatingDeployment }> = ({ deployment }) => (
  <TableRow>
    <TableCell>
      <StatusBadge label={CREATING_STATUS.label} tone={CREATING_STATUS.tone} />
    </TableCell>
    <TableCell>
      <p className="truncate font-semibold">{deployment.name || UNNAMED_CREATING_DEPLOYMENT}</p>
    </TableCell>
    <TableCell colSpan={3} />
  </TableRow>
);

const CardPlaceholder: FC = () => (
  <Card className="flex flex-col overflow-hidden" data-testid="deployment-placeholder">
    <div className="flex flex-1 flex-col gap-3 p-5">
      <div className="flex items-start justify-between gap-3">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <Skeleton className="h-4 w-48" />
    </div>
    <div className="flex items-center justify-between gap-3 border-t px-5 py-2">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-10 w-10 rounded-full" />
    </div>
  </Card>
);

const RowPlaceholder: FC = () => (
  <TableRow data-testid="deployment-placeholder">
    <TableCell>
      <Skeleton className="h-6 w-20 rounded-full" />
    </TableCell>
    <TableCell>
      <Skeleton className="h-4 w-32" />
    </TableCell>
    <TableCell>
      <Skeleton className="h-4 w-40" />
    </TableCell>
    <TableCell>
      <Skeleton className="h-4 w-36" />
    </TableCell>
    <TableCell className="pl-0">
      <Skeleton className="ml-auto h-10 w-10 rounded-full" />
    </TableCell>
  </TableRow>
);
