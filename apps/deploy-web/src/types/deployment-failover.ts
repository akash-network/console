import type { operationDefs } from "@akashnetwork/console-api-types";

export type DeploymentFailover = operationDefs["getDeploymentFailover"]["responses"][200]["content"]["application/json"]["data"];

export type DeploymentFailoverMoves = operationDefs["listDeploymentFailoverMoves"]["responses"][200]["content"]["application/json"]["data"];

export type DeploymentFailoverMove = DeploymentFailoverMoves["moves"][number];
