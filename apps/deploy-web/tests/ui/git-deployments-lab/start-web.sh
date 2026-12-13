#!/bin/sh
# Starts deploy-web for the Git deployments lab, pointed only at the lab API.
# Run from apps/deploy-web after `cp .env.local.sample .env.local` and after the lab API has written its state file.
# The session secret is a throwaway local value. The lab spec signs its test session cookie with the same one.
set -e
STATE_DIR="${GIT_DEPLOYMENTS_LAB_DIR:-/tmp/git-deployments-lab}"
API_URL="$(node -e "console.log(require('$STATE_DIR/state.json').apiUrl)")"
WEB_URL="$(node -e "console.log(require('$STATE_DIR/state.json').webUrl)")"

export PORT="$(node -e "console.log(new URL('$WEB_URL').port)")"
export AUTH0_SECRET="${GIT_DEPLOYMENTS_LAB_SESSION_SECRET:-git-deployments-lab-session-secret-not-a-real-secret}"
export AUTH0_BASE_URL="$WEB_URL"
export AUTH0_ISSUER_BASE_URL="$API_URL/no-issuer"
export BASE_API_MAINNET_URL="$API_URL" BASE_API_SANDBOX_URL="$API_URL" BASE_API_TESTNET_URL="$API_URL"
export NEXT_PUBLIC_API_BASE_URL="$API_URL"
export NEXT_PUBLIC_BASE_API_MAINNET_URL="$API_URL" NEXT_PUBLIC_BASE_API_SANDBOX_URL="$API_URL" NEXT_PUBLIC_BASE_API_TESTNET_URL="$API_URL"
export NEXT_PUBLIC_MANAGED_WALLET_NETWORK_ID=sandbox NEXT_PUBLIC_DEFAULT_NETWORK_ID=sandbox
export NEXT_PUBLIC_UNLEASH_ENABLE_ALL=true
export NEXT_PUBLIC_GA_ENABLED=false NEXT_PUBLIC_TRACKING_ENABLED=false NEXT_PUBLIC_GROWTH_CHANNEL_TRACKING_ENABLED=false
export NEXT_PUBLIC_TURNSTILE_ENABLED=false
export NEXT_TELEMETRY_DISABLED=1
# next dev does not see edits in a worktree under a dot directory without polling.
export WATCHPACK_POLLING=true

node ./scripts/copy-sdl-schema.js
exec npx next dev
