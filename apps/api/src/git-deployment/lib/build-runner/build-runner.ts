/**
 * Runs inside the builder image as its unprivileged user: fetches one commit, builds it with the Cloud Native Buildpacks lifecycle and pushes the image, with no Docker daemon.
 * It carries no value of its own, so it can be read by anyone who can read the lease; everything secret arrives through the environment and stays off command lines, which any process can read.
 * Submodules are fetched without the Git token, which reads only the imported repository, so their addresses in the untrusted .gitmodules never receive it.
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

fetch_submodules() {
  [ -f .gitmodules ] || return 0
  echo "Fetching submodules"
  GIT_ALLOW_PROTOCOL=https GIT_TERMINAL_PROMPT=0 git submodule update --init --recursive --depth 1 && return 0
  echo "Some submodules could not be fetched, so the build continues without them."
  echo "Builds only fetch public submodules over https."
}

check_source_size() {
  source_kb=$(du -sk . | cut -f1)
  if [ "$source_kb" -gt "$CONSOLE_MAX_SOURCE_KB" ]; then
    echo "The repository is larger than the source limit of $CONSOLE_MAX_SOURCE_KB KB"
    return 1
  fi
}

write_app_env() {
  mkdir -p "$STATE/platform/env" || return 1
  count=0
  for variable in $CONSOLE_APP_ENV; do
    name=\${variable%%:*}
    case "$name" in ""|[0-9]*|*[!A-Za-z0-9_]*) continue ;; esac
    printf '%s' "\${variable#*:}" | base64 -d > "$STATE/platform/env/$name" || return 1
    count=$((count + 1))
  done
  echo "Passing $count App variables to the build"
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

resolve_path() {
  resolved=$(realpath -- "$1" && echo x) || return 1
  resolved=\${resolved%?x}
}

select_app_directory() {
  app_dir="$STATE/source"
  [ -n "$CONSOLE_APP_DIR" ] || return 0
  if [ ! -d "$STATE/source/$CONSOLE_APP_DIR" ]; then
    printf 'The root directory %s is not a directory of this commit\n' "$CONSOLE_APP_DIR"
    return 1
  fi
  resolve_path "$STATE/source" || return 1
  source_root=$resolved
  resolve_path "$STATE/source/$CONSOLE_APP_DIR" || return 1
  case "$resolved/" in
    "$source_root"/*) app_dir=$resolved ;;
    *)
      printf 'The root directory %s leads out of the repository\n' "$CONSOLE_APP_DIR"
      return 1
      ;;
  esac
}

build() {
  echo "Fetching $CONSOLE_REPOSITORY at $CONSOLE_COMMIT"
  mkdir -p "$STATE/source" "$STATE/layers" "$STATE/cache" || return 1
  cd "$STATE/source" || return 1
  git init -q . || return 1
  git remote add origin "$CONSOLE_CLONE_URL" || return 1
  fetch_commit || return 1
  git checkout -q FETCH_HEAD || return 1
  check_source_size || return 1
  fetch_submodules
  check_source_size || return 1
  write_app_env || return 1
  select_app_directory || return 1
  echo "Building with Cloud Native Buildpacks"
  CNB_PLATFORM_API=0.13 CNB_REGISTRY_AUTH="$CONSOLE_REGISTRY_AUTH" timeout "$CONSOLE_BUILD_TIMEOUT_SECONDS" \\
    /cnb/lifecycle/creator -app="$app_dir" -platform="$STATE/platform" -layers="$STATE/layers" -cache-dir="$STATE/cache" -report="$STATE/report.toml" -log-level=info -no-color $CONSOLE_CREATOR_FLAGS "$CONSOLE_IMAGE"
}

pushed_digest() {
  sed -n 's/^[[:space:]]*digest[[:space:]]*=[[:space:]]*"\\(sha256:[0-9a-f]\\{64\\}\\)"[[:space:]]*$/\\1/p' "$STATE/report.toml" 2>/dev/null | head -n 1
}

result_body() {
  digest=""
  [ "$status" = "succeeded" ] && digest=$(pushed_digest)
  if [ -n "$digest" ]; then
    printf '{"status":"%s","digest":"%s"}' "$status" "$digest"
  else
    printf '{"status":"%s"}' "$status"
  fi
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

result=$(result_body)
attempt=0
until report "result" "application/json" "$result" || [ "$attempt" -ge 5 ]; do
  attempt=$((attempt + 1))
  sleep 5
done

if [ "$CONSOLE_KEEP_ALIVE" = "true" ]; then
  while true; do sleep 3600; done
fi
[ "$status" = "succeeded" ]
`;

const APP_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type RegistryCredentials = { host: string; username: string; password: string };

export type BuildRunnerInput = {
  repository: string;
  cloneUrl: string;
  /** Reads one repository for one hour. Absent for a public repository. */
  gitToken?: string;
  commitSha: string;
  /** Relative to the checkout and already validated; the script still refuses one that is missing or resolves outside it. */
  rootDirectory?: string | null;
  image: string;
  registryCredentials?: RegistryCredentials;
  insecureRegistryHost?: string;
  runImage?: string;
  reportUrl: string;
  reportToken: string;
  timeoutSeconds: number;
  maxSourceKb: number;
  /** The App's own variables, handed to the buildpacks as platform environment rather than set on the script's own process. */
  appEnv: Record<string, string>;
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
    CONSOLE_APP_DIR: input.rootDirectory ?? "",
    CONSOLE_IMAGE: input.image,
    CONSOLE_REGISTRY_AUTH: input.registryCredentials ? registryAuthOf(input.registryCredentials) : "",
    CONSOLE_CREATOR_FLAGS: creatorFlagsOf(input),
    CONSOLE_REPORT_URL: input.reportUrl,
    CONSOLE_REPORT_TOKEN: input.reportToken,
    CONSOLE_BUILD_TIMEOUT_SECONDS: String(input.timeoutSeconds),
    CONSOLE_MAX_SOURCE_KB: String(input.maxSourceKb),
    CONSOLE_KEEP_ALIVE: String(input.keepAlive),
    CONSOLE_APP_ENV: appEnvOf(input.appEnv)
  };
}

/** A value travels as base64 so the script never reads it as shell code, and a name that is not a plain file name is dropped. */
function appEnvOf(env: Record<string, string>): string {
  return Object.entries(env)
    .filter(([name]) => APP_ENV_NAME.test(name))
    .map(([name, value]) => `${name}:${Buffer.from(value).toString("base64")}`)
    .join(" ");
}

function creatorFlagsOf({ insecureRegistryHost, runImage }: BuildRunnerInput): string {
  const flags = [insecureRegistryHost && `-insecure-registry=${insecureRegistryHost}`, runImage && `-run-image=${runImage}`];

  return flags.filter(Boolean).join(" ");
}

function registryAuthOf({ host, username, password }: RegistryCredentials): string {
  return JSON.stringify({ [host]: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` });
}
