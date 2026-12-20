export const FeatureFlags = {
  NOTIFICATIONS_ALERT_CREATE: "notifications_general_alerts_create",
  TRIAL_FINGERPRINT_CHECK: "trial_fingerprint_check",
  GPU_REQUEST_ROUTING: "gpu_request_routing",
  GPU_REQUEST_RESPONSE_TARGET_EMAILS: "gpu_request_response_target_emails",
  GPU_REQUEST_RESPONSE_TARGET_SLACK_ALERTS: "gpu_request_response_target_slack_alerts",
  AFFILIATE_OPEN_ENROLLMENT: "affiliate_open_enrollment",
  TEMPLATE_MARKETPLACE: "template_marketplace",
  GPU_AVAILABILITY_ALERTS: "gpu_availability_alerts",
  GIT_DEPLOYMENTS: "git_deployments",
  TRIAL_GPU_DISABLED: "trial_gpu_disabled",
  CHAIN_INDEXER_ADDRESS_TRANSACTIONS: "chain_indexer_address_transactions",
  CHAIN_INDEXER_DASHBOARD_STATS: "chain_indexer_dashboard_stats",
  CHAIN_INDEXER_BLOCKS: "chain_indexer_blocks",
  CHAIN_INDEXER_TRANSACTIONS: "chain_indexer_transactions",
  CHAIN_INDEXER_DEPLOYMENT_MESSAGES: "chain_indexer_deployment_messages",
  CHAIN_INDEXER_DEPLOYMENT_DEPOSITS: "chain_indexer_deployment_deposits",
  CHAIN_INDEXER_GRANT_CHANGES: "chain_indexer_grant_changes",
  CHAIN_INDEXER_GRANT_MESSAGES: "chain_indexer_grant_messages",
  CHAIN_INDEXER_GPU_DEPLOYMENT_BIDS: "chain_indexer_gpu_deployment_bids",
  CHAIN_INDEXER_PROVIDER_LEASE_REVENUES: "chain_indexer_provider_lease_revenues",
  CHAIN_INDEXER_OWNER_WALLET_FREEZES: "chain_indexer_owner_wallet_freezes",
  RESERVATIONS: "reservations"
} as const;

export type FeatureFlagValue = (typeof FeatureFlags)[keyof typeof FeatureFlags];
