/**
 * Runs inside the builder image as its unprivileged user: fetches one commit, builds it with the Cloud Native Buildpacks lifecycle and pushes the image, with no Docker daemon.
 * It carries no value of its own, so it can be read by anyone who can read the lease; everything secret arrives through the environment and stays off command lines, which any process can read.
 */
export const BUILD_RUNNER_SCRIPT = `set -u
STATE=/tmp/console-build
LOG="$STATE/build.log"
mkdir -p "$STATE"
: > "$LOG"
echo 0 > "$STATE/sent"
report_token=$(printf '%s' "$CONSOLE_REPORT_TOKEN" | tr -d '\\r\\n' | sed 's/[\\\\"]/\\\\&/g')

report() {
  printf 'header = "X-Console-Build-Token: %s"\\nheader = "Content-Type: %s"\\n' "$report_token" "$2" |
    curl -fsS -m 20 -K - -X POST --data-binary "$3" "$CONSOLE_REPORT_URL/$1" >/dev/null 2>&1
}

fetch_commit() {
  if [ -z "$CONSOLE_GIT_TOKEN" ]; then
    git fetch -q --depth 1 origin "$CONSOLE_COMMIT"
    return
  fi
  GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader \\
    GIT_CONFIG_VALUE_0="Authorization: Basic $(printf 'x-access-token:%s' "$CONSOLE_GIT_TOKEN" | base64 | tr -d '\\n')" \\
    git fetch -q --depth 1 origin "$CONSOLE_COMMIT"
}

flush_logs() {
  sent=$(cat "$STATE/sent")
  size=$(wc -c < "$LOG" | tr -d ' ')
  [ "$size" -gt "$sent" ] || return 0
  length=$((size - sent))
  [ "$length" -le 262144 ] || length=262144
  tail -c "+$((sent + 1))" "$LOG" | head -c "$length" > "$STATE/chunk"
  report "logs?offset=$sent" "text/plain" "@$STATE/chunk" && echo $((sent + length)) > "$STATE/sent"
}

build() {
  echo "Fetching $CONSOLE_REPOSITORY at $CONSOLE_COMMIT"
  mkdir -p "$STATE/source" "$STATE/layers" "$STATE/cache" || return 1
  cd "$STATE/source" || return 1
  git init -q . || return 1
  git remote add origin "$CONSOLE_CLONE_URL" || return 1
  fetch_commit || return 1
  git checkout -q FETCH_HEAD || return 1
  source_kb=$(du -sk . | cut -f1)
  if [ "$source_kb" -gt "$CONSOLE_MAX_SOURCE_KB" ]; then
    echo "The repository is larger than the source limit of $CONSOLE_MAX_SOURCE_KB KB"
    return 1
  fi
  echo "Building with Cloud Native Buildpacks"
  CNB_PLATFORM_API=0.13 CNB_REGISTRY_AUTH="$CONSOLE_REGISTRY_AUTH" timeout "$CONSOLE_BUILD_TIMEOUT_SECONDS" \\
    /cnb/lifecycle/creator -app="$STATE/source" -layers="$STATE/layers" -cache-dir="$STATE/cache" -log-level=info -no-color $CONSOLE_CREATOR_FLAGS "$CONSOLE_IMAGE"
}

heartbeat() {
  report "logs?offset=$(cat "$STATE/sent")" "text/plain" ""
}

(
  quiet=0
  while [ ! -f "$STATE/done" ]; do
    sleep 1
    before=$(cat "$STATE/sent")
    flush_logs
    quiet=$((quiet + 1))
    [ "$(cat "$STATE/sent")" = "$before" ] || quiet=0
    if [ "$quiet" -ge 30 ]; then
      heartbeat
      quiet=0
    fi
  done
) &
flusher=$!

(
  build
  echo $? > "$STATE/status"
) 2>&1 | tee -a "$LOG"

status=failed
[ "$(cat "$STATE/status" 2>/dev/null)" = "0" ] && status=succeeded
[ "$(cat "$STATE/status" 2>/dev/null)" = "124" ] && echo "The build reached its time limit" | tee -a "$LOG"

: > "$STATE/done"
wait "$flusher"
failures=0
drain_deadline=$(( $(date +%s) + 120 ))
while [ "$(cat "$STATE/sent")" -lt "$(wc -c < "$LOG" | tr -d ' ')" ] && [ "$failures" -lt 20 ] && [ "$(date +%s)" -lt "$drain_deadline" ]; do
  flush_logs || { failures=$((failures + 1)); sleep 2; }
done

attempt=0
until report "result" "application/json" "{\\"status\\":\\"$status\\"}" || [ "$attempt" -ge 5 ]; do
  attempt=$((attempt + 1))
  sleep 5
done

if [ "$CONSOLE_KEEP_ALIVE" = "true" ]; then
  while true; do sleep 3600; done
fi
[ "$status" = "succeeded" ]
`;

export type RegistryCredentials = { host: string; username: string; password: string };

export type BuildRunnerInput = {
  repository: string;
  cloneUrl: string;
  /** Reads one repository for one hour. Absent for a public repository. */
  gitToken?: string;
  commitSha: string;
  image: string;
  registryCredentials?: RegistryCredentials;
  insecureRegistryHost?: string;
  runImage?: string;
  reportUrl: string;
  reportToken: string;
  timeoutSeconds: number;
  maxSourceKb: number;
  /** A lease restarts a container that exits, which would build again, so a build on a lease idles until Console closes it. */
  keepAlive: boolean;
};

/** Every name is always set, even when empty, because the script stops on an unset variable. */
export function buildRunnerEnv(input: BuildRunnerInput): Record<string, string> {
  return {
    CONSOLE_REPOSITORY: input.repository,
    CONSOLE_CLONE_URL: input.cloneUrl,
    CONSOLE_GIT_TOKEN: input.gitToken ?? "",
    CONSOLE_COMMIT: input.commitSha,
    CONSOLE_IMAGE: input.image,
    CONSOLE_REGISTRY_AUTH: input.registryCredentials ? registryAuthOf(input.registryCredentials) : "",
    CONSOLE_CREATOR_FLAGS: creatorFlagsOf(input),
    CONSOLE_REPORT_URL: input.reportUrl,
    CONSOLE_REPORT_TOKEN: input.reportToken,
    CONSOLE_BUILD_TIMEOUT_SECONDS: String(input.timeoutSeconds),
    CONSOLE_MAX_SOURCE_KB: String(input.maxSourceKb),
    CONSOLE_KEEP_ALIVE: String(input.keepAlive)
  };
}

function creatorFlagsOf({ insecureRegistryHost, runImage }: BuildRunnerInput): string {
  const flags = [insecureRegistryHost && `-insecure-registry=${insecureRegistryHost}`, runImage && `-run-image=${runImage}`];

  return flags.filter(Boolean).join(" ");
}

function registryAuthOf({ host, username, password }: RegistryCredentials): string {
  return JSON.stringify({ [host]: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` });
}
